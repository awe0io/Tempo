package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/awe0io/Tempo/services/sync/internal/devices"
	"github.com/awe0io/Tempo/services/sync/internal/httpapi"
	"github.com/awe0io/Tempo/services/sync/internal/store"
)

const (
	defaultMaxBodyBytes int64 = 2 << 20
	// Deleted tasks are remembered this long so a device that was offline can
	// still learn about the delete; see docs/SYNC_PROTOCOL.md.
	defaultTombstoneRetentionDays = 180
	minTombstoneRetentionDays     = 30
)

func main() {
	if len(os.Args) > 1 && os.Args[1] == "pair" {
		if err := runPair(os.Args[2:], os.Stdout); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) > 1 && os.Args[1] == "devices" {
		if err := runDevices(os.Args[2:], os.Stdout); err != nil {
			log.Fatal(err)
		}
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "rotate-store-id" {
		// Run with the service stopped, as the last step of restoring a backup.
		dataFile := envOrDefault("SYNC_DATA_FILE", "./data/store.json")
		storeID, err := store.RotateIdentity(dataFile)
		if err != nil {
			log.Fatal(err)
		}
		fmt.Printf("新的 store ID / New store ID: %s\n客户端下次同步会重新上传本机数据。/ Clients upload their data again on their next sync.\n", storeID)
		return
	}
	if len(os.Args) == 2 && os.Args[1] == "healthcheck" {
		if err := healthcheck(); err != nil {
			log.Print(err)
			os.Exit(1)
		}
		return
	}
	if err := run(); err != nil {
		log.Fatal(err)
	}
}

func run() error {
	config, err := loadConfig()
	if err != nil {
		return err
	}
	taskStore, err := store.OpenWithOptions(config.dataFile, store.Options{
		TombstoneRetention: config.tombstoneRetention,
	})
	if err != nil {
		return fmt.Errorf("open sync store: %w", err)
	}
	if err := store.EnsureWritableDirectory(filepath.Dir(config.devicesFile)); err != nil {
		return fmt.Errorf("devices file directory: %w", err)
	}
	registry, err := devices.Open(config.devicesFile, config.token, store.WriteFileAtomic)
	if err != nil {
		return fmt.Errorf("open device registry: %w", err)
	}
	api, err := httpapi.New(httpapi.Config{
		Token:              config.token,
		Devices:            registry,
		DisableSharedToken: config.disableSharedToken,
		AllowedOrigins:     config.allowedOrigins,
		MaxBodyBytes:       config.maxBodyBytes,
		AIBaseURL:          config.aiBaseURL,
		AIAPIKey:           config.aiAPIKey,
		AIModel:            config.aiModel,
	}, taskStore)
	if err != nil {
		return fmt.Errorf("configure API: %w", err)
	}

	server := &http.Server{
		Addr:              config.address,
		Handler:           api.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      30 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    32 << 10,
	}

	serverErrors := make(chan error, 1)
	go func() {
		log.Printf("Tempo sync listening on %s", config.address)
		serverErrors <- server.ListenAndServe()
	}()

	signals := make(chan os.Signal, 1)
	signal.Notify(signals, os.Interrupt, syscall.SIGTERM)
	select {
	case signalValue := <-signals:
		log.Printf("received %s; shutting down", signalValue)
	case err := <-serverErrors:
		if !errors.Is(err, http.ErrServerClosed) {
			return fmt.Errorf("serve: %w", err)
		}
		return nil
	}

	shutdownContext, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	if err := server.Shutdown(shutdownContext); err != nil {
		return fmt.Errorf("graceful shutdown: %w", err)
	}
	return nil
}

type appConfig struct {
	address     string
	dataFile    string
	devicesFile string
	token       string
	// disableSharedToken: apps may no longer sync with SYNC_TOKEN itself.
	disableSharedToken bool
	allowedOrigins     []string
	maxBodyBytes       int64
	// tombstoneRetention: how long deleted tasks are remembered; 0 = forever.
	tombstoneRetention time.Duration
	aiBaseURL          string
	aiAPIKey           string
	aiModel            string
}

func loadConfig() (appConfig, error) {
	config := appConfig{
		address:            envOrDefault("SYNC_ADDR", ":8080"),
		dataFile:           envOrDefault("SYNC_DATA_FILE", "./data/store.json"),
		token:              strings.TrimSpace(os.Getenv("SYNC_TOKEN")),
		maxBodyBytes:       defaultMaxBodyBytes,
		tombstoneRetention: defaultTombstoneRetentionDays * 24 * time.Hour,
		aiBaseURL:          envOrDefault("AI_BASE_URL", "https://api.openai.com/v1/chat/completions"),
		aiAPIKey:           strings.TrimSpace(os.Getenv("AI_API_KEY")),
		aiModel:            envOrDefault("AI_MODEL", "gpt-5.6-terra"),
	}
	if strings.TrimSpace(config.token) == "" {
		return appConfig{}, errors.New("SYNC_TOKEN must be set")
	}
	if origins := strings.TrimSpace(os.Getenv("SYNC_CORS_ORIGINS")); origins != "" {
		config.allowedOrigins = strings.Split(origins, ",")
	}
	if rawLimit := strings.TrimSpace(os.Getenv("SYNC_MAX_BODY_BYTES")); rawLimit != "" {
		limit, err := strconv.ParseInt(rawLimit, 10, 64)
		if err != nil || limit <= 0 {
			return appConfig{}, errors.New("SYNC_MAX_BODY_BYTES must be a positive integer")
		}
		config.maxBodyBytes = limit
	}
	config.devicesFile = envOrDefault("SYNC_DEVICES_FILE", filepath.Join(filepath.Dir(config.dataFile), "devices.json"))
	if raw := strings.TrimSpace(os.Getenv("SYNC_DISABLE_SHARED_TOKEN")); raw != "" {
		disabled, err := strconv.ParseBool(raw)
		if err != nil {
			return appConfig{}, errors.New("SYNC_DISABLE_SHARED_TOKEN must be true or false")
		}
		config.disableSharedToken = disabled
	}
	if rawDays := strings.TrimSpace(os.Getenv("SYNC_TOMBSTONE_RETENTION_DAYS")); rawDays != "" {
		days, err := strconv.Atoi(rawDays)
		if err != nil || (days != 0 && (days < minTombstoneRetentionDays || days > 3650)) {
			return appConfig{}, fmt.Errorf("SYNC_TOMBSTONE_RETENTION_DAYS must be 0 (keep forever) or %d to 3650", minTombstoneRetentionDays)
		}
		config.tombstoneRetention = time.Duration(days) * 24 * time.Hour
	}
	return config, nil
}

func envOrDefault(name, fallback string) string {
	if value := strings.TrimSpace(os.Getenv(name)); value != "" {
		return value
	}
	return fallback
}

func healthcheck() error {
	url := envOrDefault("SYNC_HEALTH_URL", "http://127.0.0.1:8080/health")
	client := &http.Client{Timeout: 3 * time.Second}
	response, err := client.Get(url)
	if err != nil {
		return fmt.Errorf("health request failed: %w", err)
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("health endpoint returned %s", response.Status)
	}
	return nil
}
