package httpapi

import (
	"encoding/json"
	"errors"
	"log"
	"net/http"
	"sort"
	"time"

	"github.com/awe0io/Tempo/services/sync/internal/devices"
)

// registerDevice exchanges the shared SYNC_TOKEN an app already holds for a
// credential of its own. Apps call it on their own after a sync answered
// with credential "shared"; this is how devices paired before per-device
// credentials move off the shared token.
func (s *Server) registerDevice(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is allowed")
		return
	}
	who, ok := s.requireAuthorization(w, r)
	if !ok {
		return
	}
	if !who.shared {
		writeError(w, http.StatusConflict, "already_device_credential", "this request already uses a device credential")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 4096)
	defer r.Body.Close()
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var input struct {
		Name string `json:"name"`
		// Key is a random value the app keeps per installation, so a retry
		// after a lost response gets the same credential, not a second one.
		Key string `json:"key"`
	}
	if err := decoder.Decode(&input); err != nil {
		s.writeDecodeError(w, err)
		return
	}
	if err := requireEOF(decoder); err != nil {
		s.writeDecodeError(w, err)
		return
	}
	device, token, err := s.devices.Register(input.Name, input.Key)
	if err != nil {
		log.Printf("register device: %v", err)
		switch {
		case errors.Is(err, devices.ErrTooMany):
			writeError(w, http.StatusInsufficientStorage, "too_many_devices", "active device limit reached; revoke devices that are no longer used")
			return
		case errors.Is(err, devices.ErrRevoked):
			writeError(w, http.StatusForbidden, "device_revoked", "this device credential was revoked; pair the device again")
			return
		case errors.Is(err, devices.ErrInvalidKey):
			writeError(w, http.StatusBadRequest, "invalid_key", "key must be at most 128 characters")
			return
		}
		writeError(w, http.StatusInternalServerError, "storage_error", "could not issue a device credential")
		return
	}
	log.Printf("device registered from shared token id=%s name=%q", device.ID, device.Name)
	writeJSON(w, http.StatusCreated, map[string]string{"token": token, "deviceId": device.ID})
}

type sharedTokenUser struct {
	Name       string    `json:"name"`
	LastSeenAt time.Time `json:"lastSeenAt"`
}

func (s *Server) listDevices(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		w.Header().Set("Allow", http.MethodGet)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only GET is allowed")
		return
	}
	if !s.requireLocalAdmin(w, r) {
		return
	}
	s.sharedMu.Lock()
	users := make([]sharedTokenUser, 0, len(s.sharedUsers))
	for name, seen := range s.sharedUsers {
		users = append(users, sharedTokenUser{Name: name, LastSeenAt: seen})
	}
	s.sharedMu.Unlock()
	sort.Slice(users, func(i, j int) bool { return users[i].Name < users[j].Name })
	writeJSON(w, http.StatusOK, map[string]any{
		"devices":            s.devices.List(),
		"sharedTokenAllowed": s.allowShared,
		"sharedTokenUsers":   users,
	})
}

func (s *Server) revokeDevice(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is allowed")
		return
	}
	if !s.requireLocalAdmin(w, r) {
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	defer r.Body.Close()
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var input struct {
		ID string `json:"id"`
	}
	if err := decoder.Decode(&input); err != nil {
		s.writeDecodeError(w, err)
		return
	}
	if err := requireEOF(decoder); err != nil {
		s.writeDecodeError(w, err)
		return
	}
	device, err := s.devices.Revoke(input.ID)
	if errors.Is(err, devices.ErrNotFound) {
		writeError(w, http.StatusNotFound, "device_not_found", "no device with this id")
		return
	}
	if err != nil {
		log.Printf("revoke device: %v", err)
		writeError(w, http.StatusInternalServerError, "storage_error", "could not revoke the device")
		return
	}
	log.Printf("device revoked id=%s name=%q", device.ID, device.Name)
	writeJSON(w, http.StatusOK, device)
}
