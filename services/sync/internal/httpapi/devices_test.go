package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/awe0io/Tempo/services/sync/internal/devices"
	"github.com/awe0io/Tempo/services/sync/internal/store"
)

type deviceTestServer struct {
	t       *testing.T
	handler http.Handler
	server  *Server
}

func newDeviceTestServer(t *testing.T, directory string, disableShared bool) deviceTestServer {
	t.Helper()
	taskStore, err := store.Open(filepath.Join(directory, "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	registry, err := devices.Open(filepath.Join(directory, "devices.json"), testToken, store.WriteFileAtomic)
	if err != nil {
		t.Fatal(err)
	}
	server, err := New(Config{Token: testToken, Devices: registry, DisableSharedToken: disableShared, MaxBodyBytes: 1 << 20}, taskStore)
	if err != nil {
		t.Fatal(err)
	}
	return deviceTestServer{t: t, handler: server.Handler(), server: server}
}

func (d deviceTestServer) do(method, path, token, remote, body string) *httptest.ResponseRecorder {
	request := httptest.NewRequest(method, path, bytes.NewReader([]byte(body)))
	if remote != "" {
		request.RemoteAddr = remote
	}
	if token != "" {
		request.Header.Set("Authorization", "Bearer "+token)
	}
	response := httptest.NewRecorder()
	d.handler.ServeHTTP(response, request)
	return response
}

func errorCode(t *testing.T, response *httptest.ResponseRecorder) string {
	t.Helper()
	var envelope struct {
		Error struct {
			Code string `json:"code"`
		} `json:"error"`
	}
	_ = json.Unmarshal(response.Body.Bytes(), &envelope)
	return envelope.Error.Code
}

func (d deviceTestServer) syncAs(token, deviceName string) syncResponse {
	d.t.Helper()
	response := d.do(http.MethodPost, "/v1/sync", token, "", `{"deviceId":"`+deviceName+`","tasks":[]}`)
	if response.Code != http.StatusOK {
		d.t.Fatalf("sync as %s: %d %s", deviceName, response.Code, response.Body)
	}
	var output syncResponse
	if err := json.Unmarshal(response.Body.Bytes(), &output); err != nil {
		d.t.Fatal(err)
	}
	return output
}

func (d deviceTestServer) register(token string) (*httptest.ResponseRecorder, map[string]string) {
	response := d.do(http.MethodPost, "/v1/devices/register", token, "", `{"name":"iPad"}`)
	var output map[string]string
	_ = json.Unmarshal(response.Body.Bytes(), &output)
	return response, output
}

func (d deviceTestServer) sharedTokenUsers() []string {
	d.t.Helper()
	response := d.do(http.MethodGet, "/v1/devices", testToken, "127.0.0.1:5000", "")
	if response.Code != http.StatusOK {
		d.t.Fatalf("device list: %d %s", response.Code, response.Body)
	}
	var listing struct {
		SharedTokenUsers []struct {
			Name string `json:"name"`
		} `json:"sharedTokenUsers"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &listing); err != nil {
		d.t.Fatal(err)
	}
	names := make([]string, 0, len(listing.SharedTokenUsers))
	for _, user := range listing.SharedTokenUsers {
		names = append(names, user.Name)
	}
	return names
}

// A device paired before per-device credentials still holds SYNC_TOKEN. Its
// sync answer says "shared"; it exchanges the token for its own credential.
func TestSharedTokenDeviceMigratesToOwnCredential(t *testing.T) {
	d := newDeviceTestServer(t, t.TempDir(), false)
	if got := d.syncAs(testToken, "old-iphone").Credential; got != "shared" {
		t.Fatalf("credential = %q, want shared", got)
	}
	response, output := d.register(testToken)
	if response.Code != http.StatusCreated || !tokenPattern.MatchString(output["token"]) || output["deviceId"] == "" {
		t.Fatalf("register: %d %s", response.Code, response.Body)
	}
	if users := d.sharedTokenUsers(); len(users) != 1 || users[0] != "old-iphone" {
		t.Fatalf("shared token users before migration = %v", users)
	}
	if got := d.syncAs(output["token"], "old-iphone").Credential; got != "device" {
		t.Fatalf("credential after migration = %q", got)
	}
	// Its first sync with its own credential takes it off the shared list.
	if users := d.sharedTokenUsers(); len(users) != 0 {
		t.Fatalf("shared token users after migration = %v", users)
	}
	// A retry with the same installation key returns the same credential.
	first := d.do(http.MethodPost, "/v1/devices/register", testToken, "", `{"name":"iPad","key":"install-9"}`)
	second := d.do(http.MethodPost, "/v1/devices/register", testToken, "", `{"name":"iPad","key":"install-9"}`)
	if first.Code != http.StatusCreated || first.Body.String() != second.Body.String() {
		t.Fatalf("keyed retry: %d %s / %s", first.Code, first.Body, second.Body)
	}
	if response, _ := d.register(output["token"]); response.Code != http.StatusConflict {
		t.Fatalf("register with a device credential = %d", response.Code)
	}
	list := d.do(http.MethodGet, "/v1/devices", testToken, "127.0.0.1:5000", "")
	if list.Code != http.StatusOK || !bytes.Contains(list.Body.Bytes(), []byte(`"old-iphone"`)) {
		t.Fatalf("device list: %d %s", list.Code, list.Body)
	}
}

// Devices often share a default name such as "iPhone". A migrated device must
// not hide another one that still uses SYNC_TOKEN under the same name.
func TestSharedTokenListKeepsSameNamedDeviceOnSharedToken(t *testing.T) {
	d := newDeviceTestServer(t, t.TempDir(), false)
	d.syncAs(testToken, "iPhone") // device A before updating
	migrated := d.do(http.MethodPost, "/v1/devices/register", testToken, "", `{"name":"iPhone","key":"install-a"}`)
	var output map[string]string
	if migrated.Code != http.StatusCreated || json.Unmarshal(migrated.Body.Bytes(), &output) != nil {
		t.Fatalf("register: %d %s", migrated.Code, migrated.Body)
	}
	d.syncAs(output["token"], "iPhone")
	if users := d.sharedTokenUsers(); len(users) != 0 {
		t.Fatalf("after A migrated = %v", users)
	}
	time.Sleep(2 * time.Millisecond)
	d.syncAs(testToken, "iPhone\\u001b[2J") // device B, not updated yet
	d.syncAs(output["token"], "iPhone")     // A keeps syncing
	if users := d.sharedTokenUsers(); len(users) != 1 || users[0] != "iPhone[2J" {
		t.Fatalf("B on the shared token = %q", users)
	}
}

func TestRevokingOneDeviceLeavesOthers(t *testing.T) {
	d := newDeviceTestServer(t, t.TempDir(), false)
	_, phone := d.register(testToken)
	_, pad := d.register(testToken)

	if response := d.do(http.MethodPost, "/v1/devices/revoke", testToken, "192.0.2.1:5000", `{"id":"`+phone["deviceId"]+`"}`); response.Code != http.StatusForbidden {
		t.Fatalf("remote revoke = %d", response.Code)
	}
	if response := d.do(http.MethodPost, "/v1/devices/revoke", pad["token"], "127.0.0.1:5000", `{"id":"`+phone["deviceId"]+`"}`); response.Code != http.StatusForbidden {
		t.Fatalf("revoke with a device credential = %d", response.Code)
	}
	if response := d.do(http.MethodPost, "/v1/devices/revoke", testToken, "127.0.0.1:5000", `{"id":"`+phone["deviceId"]+`"}`); response.Code != http.StatusOK {
		t.Fatalf("revoke = %d %s", response.Code, response.Body)
	}
	for _, path := range []string{"/v1/ping", "/v1/changes?since=0&store=x"} {
		response := d.do(http.MethodGet, path, phone["token"], "", "")
		if response.Code != http.StatusUnauthorized || errorCode(t, response) != "device_revoked" {
			t.Fatalf("revoked device on %s: %d %s", path, response.Code, response.Body)
		}
	}
	if response := d.do(http.MethodGet, "/v1/ping", pad["token"], "", ""); response.Code != http.StatusOK {
		t.Fatalf("other device after revoke = %d", response.Code)
	}
	if response := d.do(http.MethodPost, "/v1/devices/revoke", testToken, "127.0.0.1:5000", `{"id":"0000000000000000"}`); response.Code != http.StatusNotFound {
		t.Fatalf("revoke unknown = %d", response.Code)
	}
}

func TestDisabledSharedTokenOnlyWorksLocally(t *testing.T) {
	directory := t.TempDir()
	open := newDeviceTestServer(t, directory, false)
	_, phone := open.register(testToken)

	d := newDeviceTestServer(t, directory, true)
	response := d.do(http.MethodGet, "/v1/ping", testToken, "192.0.2.1:5000", "")
	if response.Code != http.StatusUnauthorized || errorCode(t, response) != "shared_token_disabled" {
		t.Fatalf("remote shared token = %d %s", response.Code, response.Body)
	}
	if response, _ := d.register(testToken); response.Code != http.StatusUnauthorized {
		t.Fatalf("remote register with disabled shared token = %d", response.Code)
	}
	if response := d.do(http.MethodGet, "/v1/devices", testToken, "127.0.0.1:5000", ""); response.Code != http.StatusOK {
		t.Fatalf("local admin with disabled shared token = %d", response.Code)
	}
	if response := d.do(http.MethodGet, "/v1/ping", phone["token"], "", ""); response.Code != http.StatusOK {
		t.Fatalf("device credential with disabled shared token = %d", response.Code)
	}
}

// Restoring a backup of the sync data brings back store.json only; the
// revocation lives in devices.json and survives, also across a restart.
func TestRestoringStoreBackupDoesNotReviveRevokedDevice(t *testing.T) {
	directory := t.TempDir()
	d := newDeviceTestServer(t, directory, false)
	_, phone := d.register(testToken)
	d.syncAs(phone["token"], "phone")
	backup, err := os.ReadFile(filepath.Join(directory, "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	if response := d.do(http.MethodPost, "/v1/devices/revoke", testToken, "127.0.0.1:5000", `{"id":"`+phone["deviceId"]+`"}`); response.Code != http.StatusOK {
		t.Fatalf("revoke = %d", response.Code)
	}
	if err := os.WriteFile(filepath.Join(directory, "store.json"), backup, 0o600); err != nil {
		t.Fatal(err)
	}
	restarted := newDeviceTestServer(t, directory, false)
	response := restarted.do(http.MethodPost, "/v1/sync", phone["token"], "", `{"deviceId":"phone","tasks":[]}`)
	if response.Code != http.StatusUnauthorized || errorCode(t, response) != "device_revoked" {
		t.Fatalf("revoked device after restore = %d %s", response.Code, response.Body)
	}
}
