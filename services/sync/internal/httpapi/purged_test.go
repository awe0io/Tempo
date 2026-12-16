package httpapi

import (
	"bytes"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"testing"
	"time"

	"github.com/awe0io/Tempo/services/sync/internal/store"
)

func TestPurgedTombstonesEndpoint(t *testing.T) {
	taskStore, err := store.OpenWithOptions(filepath.Join(t.TempDir(), "store.json"), store.Options{TombstoneRetention: 30 * 24 * time.Hour})
	if err != nil {
		t.Fatal(err)
	}
	server, err := New(Config{Token: testToken, MaxBodyBytes: 1 << 20}, taskStore)
	if err != nil {
		t.Fatal(err)
	}
	handler := server.Handler()
	old := time.Now().UTC().Add(-60 * 24 * time.Hour).Format(time.RFC3339Nano)
	recent := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339Nano)
	body := `{"deviceId":"ios","tasks":[` +
		`{"id":"gone","updatedAt":"` + old + `","deletedAt":"` + old + `"},` +
		`{"id":"held","updatedAt":"` + recent + `","deletedAt":"` + recent + `"}]}`
	if response := performSync(handler, []byte(body)); response.Code != http.StatusOK {
		t.Fatalf("sync status = %d, body = %s", response.Code, response.Body)
	}

	query := func(payload string, authorized bool) *httptest.ResponseRecorder {
		request := httptest.NewRequest(http.MethodPost, "/v1/tasks/purged", bytes.NewReader([]byte(payload)))
		if authorized {
			request.Header.Set("Authorization", "Bearer "+testToken)
		}
		response := httptest.NewRecorder()
		handler.ServeHTTP(response, request)
		return response
	}
	if response := query(`{"ids":["gone"]}`, false); response.Code != http.StatusUnauthorized {
		t.Fatalf("unauthorized status = %d", response.Code)
	}
	response := query(`{"ids":["gone","held","never"]}`, true)
	if response.Code != http.StatusOK {
		t.Fatalf("status = %d, body = %s", response.Code, response.Body)
	}
	var output struct {
		Purged []purgedTombstone `json:"purged"`
	}
	if err := json.Unmarshal(response.Body.Bytes(), &output); err != nil {
		t.Fatal(err)
	}
	if len(output.Purged) != 1 || output.Purged[0].ID != "gone" || output.Purged[0].UpdatedAt != old {
		t.Fatalf("purged = %#v", output.Purged)
	}
	if response := query(`{"ids":[],"extra":1}`, true); response.Code != http.StatusBadRequest {
		t.Fatalf("unknown field status = %d", response.Code)
	}
}
