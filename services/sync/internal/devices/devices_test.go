package devices

import (
	"os"
	"path/filepath"
	"regexp"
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
	phone, phoneToken, err := registry.Register("iPhone")
	if err != nil {
		t.Fatal(err)
	}
	_, padToken, err := registry.Register("")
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
	_, token, err := registry.Register("iPhone")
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
	device, token, err := registry.Register("")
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
