package httpapi

import (
	"context"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/awe0io/Tempo/services/sync/internal/devices"
	"github.com/awe0io/Tempo/services/sync/internal/store"
)

const (
	maxTasksPerRequest = 10_000
	// maxSharedTokenUsers caps the names kept for the shared-token list.
	maxSharedTokenUsers = 200
	maxFutureClockSkew  = 5 * time.Minute
)

var tokenPattern = regexp.MustCompile(`^[0-9a-fA-F]{64}$`)

type Config struct {
	// Token is SYNC_TOKEN: the administrator credential and the key device
	// tokens are derived from.
	Token string
	// Devices issues per-device credentials; nil keeps them in memory.
	Devices *devices.Registry
	// DisableSharedToken stops apps from using SYNC_TOKEN itself. Set it once
	// every device has a device credential; SYNC_TOKEN then works only from
	// the server's own loopback (pairing and device commands).
	DisableSharedToken bool
	AllowedOrigins     []string
	MaxBodyBytes       int64
	AIBaseURL          string
	AIAPIKey           string
	AIModel            string
}

type Server struct {
	store        *store.Store
	tokenHash    [sha256.Size]byte
	origins      map[string]struct{}
	allowAny     bool
	maxBodyBytes int64
	ai           *aiService
	pairing      *pairingState
	devices      *devices.Registry
	allowShared  bool
	sharedMu     sync.Mutex
	sharedUsers  map[string]time.Time
}

func New(config Config, taskStore *store.Store) (*Server, error) {
	if taskStore == nil {
		return nil, errors.New("task store is required")
	}
	token := strings.TrimSpace(config.Token)
	if !tokenPattern.MatchString(token) {
		return nil, errors.New("SYNC_TOKEN must contain exactly 64 hexadecimal characters")
	}
	if config.MaxBodyBytes <= 0 {
		return nil, errors.New("max body bytes must be positive")
	}

	server := &Server{
		store:        taskStore,
		tokenHash:    sha256.Sum256([]byte(token)),
		origins:      make(map[string]struct{}),
		maxBodyBytes: config.MaxBodyBytes,
		ai:           newAIService(config.AIBaseURL, config.AIAPIKey, config.AIModel),
		pairing:      newPairingState(),
		devices:      config.Devices,
		allowShared:  !config.DisableSharedToken,
		sharedUsers:  make(map[string]time.Time),
	}
	if server.devices == nil {
		server.devices = devices.NewMemory(token)
	}
	for _, configured := range config.AllowedOrigins {
		origin := strings.TrimSpace(configured)
		if origin == "" {
			continue
		}
		if origin == "*" {
			server.allowAny = true
			continue
		}
		server.origins[origin] = struct{}{}
	}
	return server, nil
}

func (s *Server) Handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.health)
	mux.HandleFunc("/v1/ping", s.ping)
	mux.HandleFunc("/v1/sync", s.sync)
	mux.HandleFunc("/v1/changes", s.changes)
	mux.HandleFunc("/v1/tasks/purged", s.purgedTombstones)
	mux.HandleFunc("/v1/ai", s.aiRequest)
	mux.HandleFunc("/v1/pairing/create", s.createPairing)
	mux.HandleFunc("/v1/pairing/redeem", s.redeemPairing)
	mux.HandleFunc("/v1/devices", s.listDevices)
	mux.HandleFunc("/v1/devices/register", s.registerDevice)
	mux.HandleFunc("/v1/devices/revoke", s.revokeDevice)
	return s.withCORS(mux)
}

func (s *Server) ping(response http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodGet {
		response.Header().Set("Allow", http.MethodGet)
		writeError(response, http.StatusMethodNotAllowed, "method_not_allowed", "only GET is allowed")
		return
	}
	if _, ok := s.requireAuthorization(response, request); !ok {
		return
	}
	writeJSON(response, http.StatusOK, map[string]string{"status": "ok"})
}

func (s *Server) health(response http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodGet {
		response.Header().Set("Allow", http.MethodGet)
		writeError(response, http.StatusMethodNotAllowed, "method_not_allowed", "only GET is allowed")
		return
	}
	if err := s.store.Ready(); err != nil {
		log.Printf("sync store is not ready: %v", err)
		writeJSON(response, http.StatusServiceUnavailable, map[string]string{"status": "unavailable"})
		return
	}
	writeJSON(response, http.StatusOK, map[string]string{"status": "ok"})
}

type syncRequest struct {
	DeviceID string            `json:"deviceId"`
	Tasks    []json.RawMessage `json:"tasks"`
	Pomodoro json.RawMessage   `json:"pomodoro,omitempty"`
	RSS      json.RawMessage   `json:"rss,omitempty"`
}

type syncResponse struct {
	Tasks      []json.RawMessage `json:"tasks"`
	Pomodoro   json.RawMessage   `json:"pomodoro,omitempty"`
	RSS        json.RawMessage   `json:"rss,omitempty"`
	ServerTime string            `json:"serverTime"`
	Revision   uint64            `json:"revision"`
	// StoreID changes when the data file is restored or replaced. A client
	// that sees a different ID uploads everything it has again.
	StoreID string `json:"storeId"`
	// Credential is "shared" when the request used SYNC_TOKEN itself; the
	// client then exchanges it for a device credential.
	Credential string `json:"credential"`
}

type changesResponse struct {
	Revision uint64 `json:"revision"`
	Changed  bool   `json:"changed"`
	StoreID  string `json:"storeId"`
}

func (s *Server) sync(response http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		response.Header().Set("Allow", http.MethodPost)
		writeError(response, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is allowed")
		return
	}
	caller, ok := s.requireAuthorization(response, request)
	if !ok {
		return
	}

	request.Body = http.MaxBytesReader(response, request.Body, s.maxBodyBytes)
	defer request.Body.Close()
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	var input syncRequest
	if err := decoder.Decode(&input); err != nil {
		s.writeDecodeError(response, err)
		return
	}
	if err := requireEOF(decoder); err != nil {
		s.writeDecodeError(response, err)
		return
	}

	input.DeviceID = strings.TrimSpace(input.DeviceID)
	if input.DeviceID == "" || len(input.DeviceID) > 128 {
		writeError(response, http.StatusBadRequest, "invalid_device_id", "deviceId must contain 1 to 128 characters")
		return
	}
	if len(input.Tasks) > maxTasksPerRequest {
		writeError(response, http.StatusBadRequest, "too_many_tasks", fmt.Sprintf("at most %d tasks are allowed", maxTasksPerRequest))
		return
	}

	credential := "device"
	if caller.shared {
		credential = "shared"
		s.noteSharedUse(input.DeviceID)
	} else {
		s.devices.Rename(caller.deviceID, input.DeviceID)
		if issued, ok := s.devices.CreatedAt(caller.deviceID); ok {
			s.forgetSharedUse(input.DeviceID, issued)
		}
	}

	tasks := make([]store.Task, 0, len(input.Tasks))
	latestAllowedUpdate := time.Now().UTC().Add(maxFutureClockSkew)
	for index, raw := range input.Tasks {
		task, err := store.ParseTask(raw)
		if err != nil {
			writeError(response, http.StatusBadRequest, "invalid_task", fmt.Sprintf("tasks[%d]: %v", index, err))
			return
		}
		if task.UpdatedAt.After(latestAllowedUpdate) {
			writeError(response, http.StatusBadRequest, "future_updated_at", fmt.Sprintf("tasks[%d].updatedAt is more than 5 minutes in the future", index))
			return
		}
		tasks = append(tasks, task)
	}
	var pomodoro *store.Pomodoro
	if len(input.Pomodoro) > 0 && string(input.Pomodoro) != "null" {
		parsed, err := store.ParsePomodoro(input.Pomodoro)
		if err != nil {
			writeError(response, http.StatusBadRequest, "invalid_pomodoro", err.Error())
			return
		}
		if parsed.UpdatedAt.After(latestAllowedUpdate) {
			writeError(response, http.StatusBadRequest, "future_updated_at", "pomodoro.updatedAt is more than 5 minutes in the future")
			return
		}
		pomodoro = &parsed
	}
	var rss *store.RSS
	if len(input.RSS) > 0 && string(input.RSS) != "null" {
		parsed, err := store.ParseRSS(input.RSS)
		if err != nil {
			writeError(response, http.StatusBadRequest, "invalid_rss", err.Error())
			return
		}
		if parsed.UpdatedAt.After(latestAllowedUpdate) {
			writeError(response, http.StatusBadRequest, "future_updated_at", "rss.updatedAt is more than 5 minutes in the future")
			return
		}
		rss = &parsed
	}
	previousRevision := s.store.Revision()
	result, err := s.store.Sync(tasks, pomodoro, rss)
	revision := result.Revision
	if err != nil {
		log.Printf("persist sync data: %v", err)
		if errors.Is(err, store.ErrCapacityExceeded) {
			writeError(response, http.StatusInsufficientStorage, "store_capacity_exceeded", "sync store task or data limit reached")
			return
		}
		writeError(response, http.StatusInternalServerError, "storage_error", "could not persist sync data")
		return
	}
	if revision > previousRevision {
		log.Printf(
			"sync change device=%q revision=%d tasks=%d pomodoro=%t rss=%t",
			input.DeviceID,
			revision,
			len(tasks),
			pomodoro != nil,
			rss != nil,
		)
	}
	writeJSON(response, http.StatusOK, syncResponse{
		Tasks:      result.Tasks,
		Pomodoro:   result.Pomodoro,
		RSS:        result.RSS,
		ServerTime: time.Now().UTC().Format(time.RFC3339Nano),
		Revision:   revision,
		StoreID:    s.store.StoreID(),
		Credential: credential,
	})
}

const maxPurgedQueryIDs = 10_000

type purgedTombstone struct {
	ID        string `json:"id"`
	UpdatedAt string `json:"updatedAt"`
}

// purgedTombstones tells a client which of its local tasks, missing from the
// task list, were deleted and purged, with the tombstone's updatedAt so it can
// apply last-write-wins itself. Ids not listed were never on this server (or
// it lost them) and should be uploaded again.
func (s *Server) purgedTombstones(response http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodPost {
		response.Header().Set("Allow", http.MethodPost)
		writeError(response, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is allowed")
		return
	}
	if _, ok := s.requireAuthorization(response, request); !ok {
		return
	}
	request.Body = http.MaxBytesReader(response, request.Body, s.maxBodyBytes)
	defer request.Body.Close()
	decoder := json.NewDecoder(request.Body)
	decoder.DisallowUnknownFields()
	var input struct {
		IDs []string `json:"ids"`
	}
	if err := decoder.Decode(&input); err != nil {
		s.writeDecodeError(response, err)
		return
	}
	if err := requireEOF(decoder); err != nil {
		s.writeDecodeError(response, err)
		return
	}
	if len(input.IDs) > maxPurgedQueryIDs {
		writeError(response, http.StatusBadRequest, "too_many_ids", fmt.Sprintf("at most %d ids are allowed", maxPurgedQueryIDs))
		return
	}
	found := s.store.PurgedTombstones(input.IDs)
	output := make([]purgedTombstone, 0, len(found))
	for _, id := range input.IDs {
		if updatedAt, ok := found[id]; ok {
			output = append(output, purgedTombstone{ID: id, UpdatedAt: updatedAt.Format(time.RFC3339Nano)})
			delete(found, id)
		}
	}
	writeJSON(response, http.StatusOK, map[string]any{"purged": output})
}

func (s *Server) changes(response http.ResponseWriter, request *http.Request) {
	if request.Method != http.MethodGet {
		response.Header().Set("Allow", http.MethodGet)
		writeError(response, http.StatusMethodNotAllowed, "method_not_allowed", "only GET is allowed")
		return
	}
	if _, ok := s.requireAuthorization(response, request); !ok {
		return
	}

	after := uint64(0)
	if raw := strings.TrimSpace(request.URL.Query().Get("since")); raw != "" {
		parsed, err := strconv.ParseUint(raw, 10, 64)
		if err != nil {
			writeError(response, http.StatusBadRequest, "invalid_revision", "since must be an unsigned integer")
			return
		}
		after = parsed
	}

	storeID := s.store.StoreID()
	// A client that names another store ID is following a history this server
	// no longer has; answer at once so it resynchronizes. Older clients do not
	// send the parameter and keep the revision-only behavior.
	if known := strings.TrimSpace(request.URL.Query().Get("store")); known != "" && known != storeID {
		writeJSON(response, http.StatusOK, changesResponse{
			Revision: s.store.Revision(),
			Changed:  true,
			StoreID:  storeID,
		})
		return
	}

	ctx, cancel := context.WithTimeout(request.Context(), 25*time.Second)
	defer cancel()
	revision := s.store.WaitForChange(ctx, after)
	writeJSON(response, http.StatusOK, changesResponse{
		Revision: revision,
		Changed:  revision != after,
		StoreID:  storeID,
	})
}

// caller is who sent an authenticated request.
type caller struct {
	shared   bool   // SYNC_TOKEN itself
	deviceID string // a device credential
}

func bearerToken(value string) (string, bool) {
	scheme, token, found := strings.Cut(strings.TrimSpace(value), " ")
	if !found || !strings.EqualFold(scheme, "Bearer") || token == "" {
		return "", false
	}
	return strings.TrimSpace(token), true
}

// authenticate resolves the bearer token. code is the error code for a
// rejected request.
func (s *Server) authenticate(request *http.Request) (caller, string) {
	token, ok := bearerToken(request.Header.Get("Authorization"))
	if !ok {
		return caller{}, "unauthorized"
	}
	presentedHash := sha256.Sum256([]byte(token))
	if subtle.ConstantTimeCompare(presentedHash[:], s.tokenHash[:]) == 1 {
		if !s.allowShared && !localServerRequest(request) {
			return caller{}, "shared_token_disabled"
		}
		return caller{shared: true}, ""
	}
	switch id, status := s.devices.Authenticate(token); status {
	case devices.Active:
		return caller{deviceID: id}, ""
	case devices.Revoked:
		return caller{}, "device_revoked"
	}
	return caller{}, "unauthorized"
}

func (s *Server) requireAuthorization(response http.ResponseWriter, request *http.Request) (caller, bool) {
	who, code := s.authenticate(request)
	if code == "" {
		return who, true
	}
	message := "a valid bearer token is required"
	switch code {
	case "device_revoked":
		message = "this device credential was revoked; pair the device again"
	case "shared_token_disabled":
		message = "the shared sync token is disabled; pair the device again"
	}
	response.Header().Set("WWW-Authenticate", `Bearer realm="tempo-sync"`)
	writeError(response, http.StatusUnauthorized, code, message)
	return caller{}, false
}

// requireLocalAdmin admits only SYNC_TOKEN from the server's own loopback,
// with no proxy headers: the CLI inside the container, never an app.
func (s *Server) requireLocalAdmin(response http.ResponseWriter, request *http.Request) bool {
	who, ok := s.requireAuthorization(response, request)
	if !ok {
		return false
	}
	if !who.shared || !localServerRequest(request) {
		writeError(response, http.StatusForbidden, "server_only", "run this from the server terminal")
		return false
	}
	return true
}

func localServerRequest(request *http.Request) bool {
	host, _, err := net.SplitHostPort(request.RemoteAddr)
	ip := net.ParseIP(host)
	return err == nil && ip != nil && ip.IsLoopback() &&
		request.Header.Get("Forwarded") == "" &&
		request.Header.Get("X-Forwarded-For") == "" &&
		request.Header.Get("X-Real-IP") == "" &&
		request.Header.Get("X-Forwarded-Host") == "" &&
		request.Header.Get("X-Forwarded-Proto") == "" &&
		request.Header.Get("Via") == ""
}

// noteSharedUse remembers which devices still sync with SYNC_TOKEN, so the
// administrator can see when it is safe to turn shared access off. Devices
// are keyed by the name they report, which several devices may share.
func (s *Server) noteSharedUse(deviceName string) {
	deviceName = devices.CleanName(deviceName)
	if deviceName == "" {
		return
	}
	s.sharedMu.Lock()
	defer s.sharedMu.Unlock()
	if _, seen := s.sharedUsers[deviceName]; !seen {
		if len(s.sharedUsers) >= maxSharedTokenUsers {
			return
		}
		log.Printf("shared sync token used by device=%q; it switches to its own credential once updated", deviceName)
	}
	s.sharedUsers[deviceName] = time.Now().UTC()
}

// forgetSharedUse takes a name off the shared-token list when a device
// credential issued after the name's last shared-token sync reports it: that
// sync was this device before it migrated. A device still on SYNC_TOKEN under
// the same name syncs again after the credential was issued and stays listed.
func (s *Server) forgetSharedUse(deviceName string, issued time.Time) {
	deviceName = devices.CleanName(deviceName)
	s.sharedMu.Lock()
	defer s.sharedMu.Unlock()
	if last, seen := s.sharedUsers[deviceName]; seen && !last.After(issued) {
		delete(s.sharedUsers, deviceName)
	}
}

func (s *Server) writeDecodeError(response http.ResponseWriter, err error) {
	var tooLarge *http.MaxBytesError
	if errors.As(err, &tooLarge) {
		writeError(response, http.StatusRequestEntityTooLarge, "request_too_large", fmt.Sprintf("request body exceeds %d bytes", s.maxBodyBytes))
		return
	}
	writeError(response, http.StatusBadRequest, "invalid_json", "request body must be one valid JSON object")
}

func (s *Server) withCORS(next http.Handler) http.Handler {
	return http.HandlerFunc(func(response http.ResponseWriter, request *http.Request) {
		origin := request.Header.Get("Origin")
		if origin != "" {
			response.Header().Add("Vary", "Origin")
			if !s.originAllowed(origin) {
				writeError(response, http.StatusForbidden, "origin_not_allowed", "request origin is not allowed")
				return
			}
			if s.allowAny {
				response.Header().Set("Access-Control-Allow-Origin", "*")
			} else {
				response.Header().Set("Access-Control-Allow-Origin", origin)
			}
		}
		if request.Method == http.MethodOptions {
			if origin == "" {
				writeError(response, http.StatusBadRequest, "missing_origin", "preflight request requires Origin")
				return
			}
			response.Header().Add("Vary", "Access-Control-Request-Method")
			response.Header().Add("Vary", "Access-Control-Request-Headers")
			expectedMethod := ""
			switch request.URL.Path {
			case "/v1/sync", "/v1/tasks/purged":
				expectedMethod = http.MethodPost
			case "/v1/ping", "/v1/changes":
				expectedMethod = http.MethodGet
			default:
				writeError(response, http.StatusNotFound, "not_found", "preflight path is not available")
				return
			}
			if request.Header.Get("Access-Control-Request-Method") != expectedMethod {
				writeError(response, http.StatusMethodNotAllowed, "method_not_allowed", "preflight method must be "+expectedMethod)
				return
			}
			if unsupported := unsupportedCORSHeader(request.Header.Get("Access-Control-Request-Headers")); unsupported != "" {
				writeError(response, http.StatusForbidden, "header_not_allowed", "preflight header is not allowed: "+unsupported)
				return
			}
			response.Header().Set("Access-Control-Allow-Methods", expectedMethod)
			response.Header().Set("Access-Control-Allow-Headers", "Authorization, Content-Type")
			response.Header().Set("Access-Control-Max-Age", "600")
			response.WriteHeader(http.StatusNoContent)
			return
		}
		next.ServeHTTP(response, request)
	})
}

func unsupportedCORSHeader(value string) string {
	for _, part := range strings.Split(value, ",") {
		header := strings.TrimSpace(part)
		if header == "" || strings.EqualFold(header, "Authorization") || strings.EqualFold(header, "Content-Type") {
			continue
		}
		return header
	}
	return ""
}

func (s *Server) originAllowed(origin string) bool {
	if s.allowAny {
		return true
	}
	_, allowed := s.origins[origin]
	return allowed
}

func writeJSON(response http.ResponseWriter, status int, value any) {
	response.Header().Set("Content-Type", "application/json; charset=utf-8")
	response.Header().Set("Cache-Control", "no-store")
	response.Header().Set("X-Content-Type-Options", "nosniff")
	response.WriteHeader(status)
	_ = json.NewEncoder(response).Encode(value)
}

func writeError(response http.ResponseWriter, status int, code, message string) {
	writeJSON(response, status, map[string]any{
		"error": map[string]string{
			"code":    code,
			"message": message,
		},
	})
}

func requireEOF(decoder *json.Decoder) error {
	var extra any
	err := decoder.Decode(&extra)
	if errors.Is(err, io.EOF) {
		return nil
	}
	if err == nil {
		return errors.New("multiple JSON values are not allowed")
	}
	return err
}
