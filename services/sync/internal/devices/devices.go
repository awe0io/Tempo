// Package devices issues and revokes per-device sync credentials.
//
// A device token is HMAC-SHA256(SYNC_TOKEN, "tempo-device-v1" | id | nonce),
// hex encoded, so it has the same 64-hex shape every client already accepts.
// The registry stores only the id, nonce, name and revocation time; the token
// itself is never stored. Two properties follow:
//
//   - Revoking a device marks it in devices.json, which is a separate file
//     from the sync data. Restoring store.json from a backup (the documented
//     backup contains only that file) cannot bring a revoked device back.
//   - Rotating SYNC_TOKEN changes every derived token at once. SYNC_TOKEN
//     lives in the environment, outside any data backup, so it is the
//     revocation of last resort, for example after a whole-volume snapshot
//     restore that brought back an old devices.json as well.
package devices

import (
	"bytes"
	"crypto/hmac"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	formatVersion = 1
	// maxDevices bounds active credentials; maxEntries bounds the file, and
	// beyond it the longest-revoked entries are recycled (their tokens stay
	// invalid: a token without an entry is unknown).
	maxDevices     = 200
	maxEntries     = 1000
	maxKeyLength   = 128
	maxNameLength  = 128
	maxFileSize    = 2 << 20
	tokenDomain    = "tempo-device-v1"
	idBytes        = 8
	nonceBytes     = 16
	defaultNameFmt = "设备 %s"
)

var (
	ErrNotFound   = errors.New("device not found")
	ErrTooMany    = errors.New("too many active devices")
	ErrRevoked    = errors.New("device credential revoked")
	ErrInvalidKey = errors.New("invalid registration key")
)

// Status is the outcome of checking a presented token.
type Status int

const (
	Unknown Status = iota
	Active
	Revoked
)

// Device is one registry entry as listed to the administrator.
type Device struct {
	ID         string     `json:"id"`
	Name       string     `json:"name"`
	CreatedAt  time.Time  `json:"createdAt"`
	RevokedAt  *time.Time `json:"revokedAt,omitempty"`
	LastSeenAt *time.Time `json:"lastSeenAt,omitempty"`
}

type entry struct {
	ID        string     `json:"id"`
	Name      string     `json:"name"`
	Nonce     string     `json:"nonce"`
	CreatedAt time.Time  `json:"createdAt"`
	RevokedAt *time.Time `json:"revokedAt,omitempty"`
	// Key is the SHA-256 of the client's registration key, which makes a
	// repeated registration (lost response, retry) return the same device.
	Key string `json:"key,omitempty"`
}

type fileState struct {
	Version int     `json:"version"`
	Devices []entry `json:"devices"`
}

// WriteFunc persists bytes atomically (store.WriteFileAtomic in production).
type WriteFunc func(path string, payload []byte) error

type Registry struct {
	mu       sync.Mutex
	path     string
	key      []byte
	write    WriteFunc
	now      func() time.Time
	entries  map[string]*entry
	byHash   map[[sha256.Size]byte]string
	lastSeen map[string]time.Time
}

// Open loads the registry at path (a missing file is an empty registry).
// adminToken is SYNC_TOKEN, the key every device token is derived from.
func Open(path, adminToken string, write WriteFunc) (*Registry, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("devices file path is required")
	}
	if adminToken == "" {
		return nil, errors.New("admin token is required")
	}
	r := &Registry{
		path:     path,
		key:      []byte(adminToken),
		write:    write,
		now:      time.Now,
		entries:  make(map[string]*entry),
		byHash:   make(map[[sha256.Size]byte]string),
		lastSeen: make(map[string]time.Time),
	}
	raw, err := os.ReadFile(path)
	if errors.Is(err, os.ErrNotExist) {
		return r, nil
	}
	if err != nil {
		return nil, fmt.Errorf("read devices file: %w", err)
	}
	if len(raw) > maxFileSize {
		return nil, fmt.Errorf("devices file exceeds %d bytes", maxFileSize)
	}
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var state fileState
	if err := decoder.Decode(&state); err != nil {
		return nil, fmt.Errorf("decode devices file: %w", err)
	}
	if state.Version != formatVersion {
		return nil, fmt.Errorf("unsupported devices file version %d", state.Version)
	}
	for index := range state.Devices {
		item := state.Devices[index]
		if !validHex(item.ID, idBytes) || !validHex(item.Nonce, nonceBytes) {
			return nil, fmt.Errorf("invalid device entry %d", index)
		}
		if _, duplicate := r.entries[item.ID]; duplicate {
			return nil, fmt.Errorf("duplicate device id %s", item.ID)
		}
		r.entries[item.ID] = &item
		r.byHash[r.tokenHash(&item)] = item.ID
	}
	return r, nil
}

func validHex(value string, size int) bool {
	decoded, err := hex.DecodeString(value)
	return err == nil && len(decoded) == size
}

func (r *Registry) token(item *entry) string {
	mac := hmac.New(sha256.New, r.key)
	mac.Write([]byte(tokenDomain))
	mac.Write([]byte{0})
	mac.Write([]byte(item.ID))
	mac.Write([]byte{0})
	mac.Write([]byte(item.Nonce))
	return hex.EncodeToString(mac.Sum(nil))
}

func (r *Registry) tokenHash(item *entry) [sha256.Size]byte {
	return sha256.Sum256([]byte(r.token(item)))
}

func randomHex(size int) (string, error) {
	raw := make([]byte, size)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return hex.EncodeToString(raw), nil
}

// CleanName strips control characters and limits a device name's length.
func CleanName(name string) string {
	name = strings.TrimSpace(strings.Map(func(r rune) rune {
		if r < 0x20 || r == 0x7f {
			return -1
		}
		return r
	}, name))
	if len([]rune(name)) > maxNameLength {
		name = string([]rune(name)[:maxNameLength])
	}
	return name
}

// Register issues a credential for a new device and returns it with its id.
// A non-empty key makes the call idempotent: registering again with the same
// key returns the same device and credential, or ErrRevoked once revoked.
func (r *Registry) Register(name, key string) (Device, string, error) {
	if len(key) > maxKeyLength {
		return Device{}, "", ErrInvalidKey
	}
	var keyHash string
	if key != "" {
		sum := sha256.Sum256([]byte(key))
		keyHash = hex.EncodeToString(sum[:])
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	active := 0
	for _, item := range r.entries {
		if keyHash != "" && item.Key == keyHash {
			if item.RevokedAt != nil {
				return Device{}, "", ErrRevoked
			}
			return r.deviceLocked(item), r.token(item), nil
		}
		if item.RevokedAt == nil {
			active++
		}
	}
	if active >= maxDevices {
		return Device{}, "", ErrTooMany
	}
	id, err := randomHex(idBytes)
	if err != nil {
		return Device{}, "", err
	}
	nonce, err := randomHex(nonceBytes)
	if err != nil {
		return Device{}, "", err
	}
	evicted := r.recycleRevokedLocked()
	now := r.now().UTC()
	name = CleanName(name)
	if name == "" {
		name = fmt.Sprintf(defaultNameFmt, now.Format("2006-01-02 15:04"))
	}
	item := &entry{ID: id, Name: name, Nonce: nonce, CreatedAt: now, Key: keyHash}
	r.entries[id] = item
	if err := r.persistLocked(); err != nil {
		delete(r.entries, id)
		for _, old := range evicted {
			r.entries[old.ID] = old
		}
		return Device{}, "", err
	}
	for _, old := range evicted {
		delete(r.byHash, r.tokenHash(old))
		delete(r.lastSeen, old.ID)
	}
	r.byHash[r.tokenHash(item)] = id
	return r.deviceLocked(item), r.token(item), nil
}

// recycleRevokedLocked removes the longest-revoked entries until one more
// fits, and returns them so a failed write can put them back. Active entries
// are never removed; with at most maxDevices active there is always room.
func (r *Registry) recycleRevokedLocked() []*entry {
	excess := len(r.entries) - maxEntries + 1
	if excess <= 0 {
		return nil
	}
	revoked := make([]*entry, 0, len(r.entries))
	for _, item := range r.entries {
		if item.RevokedAt != nil {
			revoked = append(revoked, item)
		}
	}
	sort.Slice(revoked, func(i, j int) bool {
		if !revoked[i].RevokedAt.Equal(*revoked[j].RevokedAt) {
			return revoked[i].RevokedAt.Before(*revoked[j].RevokedAt)
		}
		return revoked[i].ID < revoked[j].ID
	})
	if excess > len(revoked) {
		excess = len(revoked)
	}
	for _, item := range revoked[:excess] {
		delete(r.entries, item.ID)
	}
	return revoked[:excess]
}

// CreatedAt returns when a device's credential was issued.
func (r *Registry) CreatedAt(id string) (time.Time, bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	item := r.entries[id]
	if item == nil {
		return time.Time{}, false
	}
	return item.CreatedAt, true
}

// Authenticate checks a presented bearer token.
func (r *Registry) Authenticate(token string) (string, Status) {
	hash := sha256.Sum256([]byte(token))
	r.mu.Lock()
	defer r.mu.Unlock()
	id, ok := r.byHash[hash]
	if !ok {
		return "", Unknown
	}
	item := r.entries[id]
	if item == nil {
		return "", Unknown
	}
	if item.RevokedAt != nil {
		return id, Revoked
	}
	r.lastSeen[id] = r.now().UTC()
	return id, Active
}

// Rename records the name a device reports for itself (its sync deviceId),
// so pairing-issued entries get a readable name after their first sync.
func (r *Registry) Rename(id, name string) {
	name = CleanName(name)
	if name == "" {
		return
	}
	r.mu.Lock()
	defer r.mu.Unlock()
	item := r.entries[id]
	if item == nil || item.Name == name || item.RevokedAt != nil {
		return
	}
	previous := item.Name
	item.Name = name
	if err := r.persistLocked(); err != nil {
		item.Name = previous
	}
}

// Revoke stops a device's credential immediately and permanently. The entry
// stays in the file so the token keeps failing as revoked, not unknown.
func (r *Registry) Revoke(id string) (Device, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	item := r.entries[id]
	if item == nil {
		return Device{}, ErrNotFound
	}
	if item.RevokedAt == nil {
		now := r.now().UTC()
		item.RevokedAt = &now
		if err := r.persistLocked(); err != nil {
			item.RevokedAt = nil
			return Device{}, err
		}
	}
	return r.deviceLocked(item), nil
}

// List returns every device, active first, then by creation time.
func (r *Registry) List() []Device {
	r.mu.Lock()
	defer r.mu.Unlock()
	result := make([]Device, 0, len(r.entries))
	for _, item := range r.entries {
		result = append(result, r.deviceLocked(item))
	}
	sort.Slice(result, func(i, j int) bool {
		if (result[i].RevokedAt == nil) != (result[j].RevokedAt == nil) {
			return result[i].RevokedAt == nil
		}
		return result[i].CreatedAt.Before(result[j].CreatedAt)
	})
	return result
}

func (r *Registry) deviceLocked(item *entry) Device {
	device := Device{ID: item.ID, Name: item.Name, CreatedAt: item.CreatedAt, RevokedAt: item.RevokedAt}
	if seen, ok := r.lastSeen[item.ID]; ok {
		device.LastSeenAt = &seen
	}
	return device
}

func (r *Registry) persistLocked() error {
	state := fileState{Version: formatVersion, Devices: make([]entry, 0, len(r.entries))}
	for _, item := range r.entries {
		state.Devices = append(state.Devices, *item)
	}
	sort.Slice(state.Devices, func(i, j int) bool { return state.Devices[i].ID < state.Devices[j].ID })
	payload, err := json.MarshalIndent(state, "", "  ")
	if err != nil {
		return err
	}
	if err := r.write(r.path, append(payload, '\n')); err != nil {
		return fmt.Errorf("persist devices file: %w", err)
	}
	return nil
}

// NewMemory returns a registry that is never written to disk (tests).
func NewMemory(adminToken string) *Registry {
	return &Registry{
		path:     "memory",
		key:      []byte(adminToken),
		write:    func(string, []byte) error { return nil },
		now:      time.Now,
		entries:  make(map[string]*entry),
		byHash:   make(map[[sha256.Size]byte]string),
		lastSeen: make(map[string]time.Time),
	}
}
