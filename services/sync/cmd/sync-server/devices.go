package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"time"
)

var deviceIDPattern = regexp.MustCompile(`^[0-9a-f]{16}$`)

type deviceListing struct {
	Devices []struct {
		ID         string     `json:"id"`
		Name       string     `json:"name"`
		CreatedAt  time.Time  `json:"createdAt"`
		RevokedAt  *time.Time `json:"revokedAt"`
		LastSeenAt *time.Time `json:"lastSeenAt"`
	} `json:"devices"`
	SharedTokenAllowed bool `json:"sharedTokenAllowed"`
	SharedTokenUsers   []struct {
		Name       string    `json:"name"`
		LastSeenAt time.Time `json:"lastSeenAt"`
	} `json:"sharedTokenUsers"`
}

// runDevices lists devices or revokes one, through the running service.
func runDevices(arguments []string, output io.Writer) error {
	switch {
	case len(arguments) == 0:
		return listDevices(output)
	case len(arguments) == 2 && arguments[0] == "revoke":
		return revokeDevice(arguments[1], output)
	}
	return errors.New("usage: tempo-sync devices | tempo-sync devices revoke <id>")
}

func listDevices(output io.Writer) error {
	response, err := localAdminRequest(http.MethodGet, "/v1/devices", "")
	if err != nil {
		return err
	}
	defer response.Body.Close()
	if response.StatusCode != http.StatusOK {
		return fmt.Errorf("local sync service returned HTTP %d", response.StatusCode)
	}
	var listing deviceListing
	if err := json.NewDecoder(io.LimitReader(response.Body, 4<<20)).Decode(&listing); err != nil {
		return errors.New("invalid device list")
	}
	format := func(t *time.Time) string {
		if t == nil {
			return "-"
		}
		return t.Local().Format("2006-01-02 15:04")
	}
	fmt.Fprintln(output, "ID                 状态/State  名称/Name  创建/Created  最近/Last seen")
	for _, device := range listing.Devices {
		state := "active"
		if device.RevokedAt != nil {
			state = "revoked " + format(device.RevokedAt)
		}
		created := device.CreatedAt
		fmt.Fprintf(output, "%s  %s  %s  %s  %s\n", device.ID, state, device.Name, format(&created), format(device.LastSeenAt))
	}
	if len(listing.SharedTokenUsers) > 0 {
		fmt.Fprintln(output, "\n仍在使用共享 SYNC_TOKEN 的设备（自本次启动）/ Devices still on the shared SYNC_TOKEN (since start):")
		for _, user := range listing.SharedTokenUsers {
			last := user.LastSeenAt
			fmt.Fprintf(output, "  %s  %s\n", user.Name, format(&last))
		}
	}
	if listing.SharedTokenAllowed {
		fmt.Fprintln(output, "\n共享 SYNC_TOKEN 仍可用于同步；所有设备都有自己的凭据后，设置 SYNC_DISABLE_SHARED_TOKEN=true。\nThe shared SYNC_TOKEN still works for sync; set SYNC_DISABLE_SHARED_TOKEN=true once every device has its own credential.")
	}
	return nil
}

func revokeDevice(id string, output io.Writer) error {
	if !deviceIDPattern.MatchString(id) {
		return errors.New("device id must be 16 hexadecimal characters (see tempo-sync devices)")
	}
	response, err := localAdminRequest(http.MethodPost, "/v1/devices/revoke", `{"id":"`+id+`"}`)
	if err != nil {
		return err
	}
	defer response.Body.Close()
	switch response.StatusCode {
	case http.StatusOK:
		fmt.Fprintf(output, "已停用 %s，立即生效。/ Revoked %s; effective immediately.\n", id, id)
		return nil
	case http.StatusNotFound:
		return fmt.Errorf("no device %s", id)
	}
	return fmt.Errorf("local sync service returned HTTP %d", response.StatusCode)
}
