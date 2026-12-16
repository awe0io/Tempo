package devices

import (
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

const adminToken = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

func writeFile(path string, payload []byte) error { return os.WriteFile(path, payload, 0o600) }

func TestRegisterAuthenticateRevokePersist(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	registry, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	phone, phoneToken, err := registry.Register("iPhone", "")
	if err != nil {
		t.Fatal(err)
	}
	_, padToken, err := registry.Register("", "")
	if err != nil {
		t.Fatal(err)
	}
	if !regexp.MustCompile(`^[0-9a-f]{64}$`).MatchString(phoneToken) || phoneToken == adminToken || phoneToken == padToken {
		t.Fatalf("bad device token %q", phoneToken)
	}
	raw, _ := os.ReadFile(path)
	if regexp.MustCompile(phoneToken).Match(raw) {
		t.Fatal("device token stored in the registry file")
	}
	if id, status := registry.Authenticate(phoneToken); status != Active || id != phone.ID {
		t.Fatalf("authenticate = %s %v", id, status)
	}
	if _, err := registry.Revoke(phone.ID); err != nil {
		t.Fatal(err)
	}
	if _, status := registry.Authenticate(phoneToken); status != Revoked {
		t.Fatalf("revoked token status = %v", status)
	}

	reopened, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, status := reopened.Authenticate(phoneToken); status != Revoked {
		t.Fatalf("revocation not persisted: %v", status)
	}
	if _, status := reopened.Authenticate(padToken); status != Active {
		t.Fatalf("other device lost access: %v", status)
	}
	if _, err := reopened.Revoke("0000000000000000"); err != ErrNotFound {
		t.Fatalf("revoke unknown = %v", err)
	}
}

// SYNC_TOKEN lives outside every data backup; rotating it invalidates all
// device credentials at once, even if an old devices.json comes back.
func TestRotatingAdminTokenInvalidatesDeviceTokens(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	registry, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	_, token, err := registry.Register("iPhone", "")
	if err != nil {
		t.Fatal(err)
	}
	rotated, err := Open(path, "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210", writeFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, status := rotated.Authenticate(token); status != Unknown {
		t.Fatalf("old device token after SYNC_TOKEN rotation = %v", status)
	}
}

func TestRenameAndList(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	registry, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	device, token, err := registry.Register("", "")
	if err != nil {
		t.Fatal(err)
	}
	registry.Authenticate(token)
	registry.Rename(device.ID, "  Mac\x00mini  ")
	reopened, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	list := reopened.List()
	if len(list) != 1 || list[0].Name != "Macmini" {
		t.Fatalf("list after rename = %+v", list)
	}
	if registry.List()[0].LastSeenAt == nil {
		t.Fatal("last seen not tracked")
	}
}

func TestOpenRejectsCorruptRegistry(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	for _, content := range []string{
		`{"version":2,"devices":[]}`,
		`{"version":1,"devices":[{"id":"zz","nonce":"00","name":"x","createdAt":"2026-01-01T00:00:00Z"}]}`,
		`{"version":1,"devices":[],"extra":true}`,
	} {
		if err := os.WriteFile(path, []byte(content), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := Open(path, adminToken, writeFile); err == nil {
			t.Fatalf("accepted %s", content)
		}
	}
}

// Review: with 1,000 entries, revoked ones included, registration used to be
// refused for good. Only active devices are capped; the longest-revoked
// entries are recycled and their tokens stay rejected.
func TestRevokedEntriesAreRecycledAtCapacity(t *testing.T) {
	path := filepath.Join(t.TempDir(), "devices.json")
	registry, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	var firstRevokedToken string
	for index := 0; index < maxEntries; index++ {
		device, token, err := registry.Register("old", "")
		if err != nil {
			t.Fatalf("register %d: %v", index, err)
		}
		if _, err := registry.Revoke(device.ID); err != nil {
			t.Fatal(err)
		}
		if index == 0 {
			firstRevokedToken = token
		}
	}
	if len(registry.List()) != maxEntries {
		t.Fatalf("entries = %d", len(registry.List()))
	}
	_, token, err := registry.Register("new phone", "")
	if err != nil {
		t.Fatalf("register with only revoked entries at capacity: %v", err)
	}
	if len(registry.List()) != maxEntries {
		t.Fatalf("entries after recycling = %d, want %d", len(registry.List()), maxEntries)
	}
	if _, status := registry.Authenticate(firstRevokedToken); status == Active {
		t.Fatal("recycled revoked token became valid")
	}
	if _, status := registry.Authenticate(token); status != Active {
		t.Fatalf("new device status = %v", status)
	}
	reopened, err := Open(path, adminToken, writeFile)
	if err != nil {
		t.Fatal(err)
	}
	if _, status := reopened.Authenticate(firstRevokedToken); status == Active {
		t.Fatal("recycled revoked token valid after reopen")
	}
}

func TestActiveDeviceLimit(t *testing.T) {
	registry := NewMemory(adminToken)
	for index := 0; index < maxDevices; index++ {
		if _, _, err := registry.Register("d", ""); err != nil {
			t.Fatal(err)
		}
	}
	if _, _, err := registry.Register("one too many", ""); err != ErrTooMany {
		t.Fatalf("over the active limit: %v", err)
	}
	device := registry.List()[0]
	if _, err := registry.Revoke(device.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := registry.Register("after revoke", ""); err != nil {
		t.Fatalf("register after freeing a slot: %v", err)
	}
}

// Review: a retried registration (lost response, relaunch) must not leave a
// second credential behind.
func TestRegistrationKeyIsIdempotent(t *testing.T) {
	registry := NewMemory(adminToken)
	first, firstToken, err := registry.Register("iPhone", "install-1")
	if err != nil {
		t.Fatal(err)
	}
	again, againToken, err := registry.Register("iPhone", "install-1")
	if err != nil {
		t.Fatal(err)
	}
	if again.ID != first.ID || againToken != firstToken || len(registry.List()) != 1 {
		t.Fatalf("retry created another device: %s vs %s, %d entries", first.ID, again.ID, len(registry.List()))
	}
	other, _, err := registry.Register("iPad", "install-2")
	if err != nil || other.ID == first.ID {
		t.Fatalf("different key shared a device: %v", err)
	}
	if _, err := registry.Revoke(first.ID); err != nil {
		t.Fatal(err)
	}
	if _, _, err := registry.Register("iPhone", "install-1"); err != ErrRevoked {
		t.Fatalf("re-register a revoked key = %v", err)
	}
	if _, _, err := registry.Register("x", strings.Repeat("k", maxKeyLength+1)); err != ErrInvalidKey {
		t.Fatalf("overlong key = %v", err)
	}
}
