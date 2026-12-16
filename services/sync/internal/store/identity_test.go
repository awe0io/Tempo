package store

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

func copyFile(t *testing.T, from, to string) {
	t.Helper()
	data, err := os.ReadFile(from)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(to, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func taskIDs(t *testing.T, raw []json.RawMessage) []string {
	t.Helper()
	ids := make([]string, 0, len(raw))
	for _, item := range raw {
		var task struct {
			ID string `json:"id"`
		}
		if err := json.Unmarshal(item, &task); err != nil {
			t.Fatal(err)
		}
		ids = append(ids, task.ID)
	}
	return ids
}

func TestRestartKeepsStoreIDAndRevision(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	first, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(first.StoreID()) != 32 {
		t.Fatalf("store id = %q", first.StoreID())
	}
	if _, err := first.Merge([]Task{mustTask(t, `{"id":"a","updatedAt":"2026-08-22T10:00:00Z"}`)}); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.StoreID() != first.StoreID() || reopened.Revision() != first.Revision() {
		t.Fatalf("restart changed identity: id %s -> %s, revision %d -> %d",
			first.StoreID(), reopened.StoreID(), first.Revision(), reopened.Revision())
	}
}

// The case found in review: back up after task A, sync task B, restore the
// backup. The restored server used to report a revision above what clients
// remembered, so nothing told them to upload B again.
func TestRestoredBackupGetsNewStoreIDAndItsOwnRevision(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "store.json")
	backup := filepath.Join(directory, "backup.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := taskStore.Merge([]Task{mustTask(t, `{"id":"a","updatedAt":"2026-08-22T10:00:00Z"}`)}); err != nil {
		t.Fatal(err)
	}
	backupRevision := taskStore.Revision()
	copyFile(t, path, backup)
	if _, err := taskStore.Merge([]Task{mustTask(t, `{"id":"b","updatedAt":"2026-08-22T11:00:00Z"}`)}); err != nil {
		t.Fatal(err)
	}
	clientRevision := taskStore.Revision()
	clientStoreID := taskStore.StoreID()

	copyFile(t, backup, path) // documented restore: only store.json comes back
	restored, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if restored.StoreID() == clientStoreID {
		t.Fatal("restored backup kept the store id; clients cannot tell they must upload again")
	}
	if restored.Revision() != backupRevision || restored.Revision() >= clientRevision {
		t.Fatalf("restored revision = %d, backup = %d, client saw %d", restored.Revision(), backupRevision, clientRevision)
	}
	merged, err := restored.Merge(nil)
	if err != nil {
		t.Fatal(err)
	}
	if ids := taskIDs(t, merged); len(ids) != 1 || ids[0] != "a" {
		t.Fatalf("restored tasks = %v", ids)
	}
	// The new ID is persisted: a later restart keeps it.
	again, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if again.StoreID() != restored.StoreID() {
		t.Fatalf("store id changed again on restart: %s -> %s", restored.StoreID(), again.StoreID())
	}
}

func TestEditedDataFileGetsNewStoreID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	before := taskStore.StoreID()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, append(data, ' '), 0o600); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.StoreID() == before {
		t.Fatal("hand-edited data file kept its store id")
	}
}

func TestMissingHeadRotatesStoreID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(HeadPath(path)); err != nil {
		t.Fatal(err)
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.StoreID() == taskStore.StoreID() {
		t.Fatal("data file without a head kept its store id")
	}
}

// A whole-volume snapshot brings back the head too, so startup cannot tell;
// the restore procedure rotates the ID explicitly.
func TestWholeVolumeRestoreNeedsExplicitRotation(t *testing.T) {
	directory := t.TempDir()
	path := filepath.Join(directory, "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := taskStore.Merge([]Task{mustTask(t, `{"id":"a","updatedAt":"2026-08-22T10:00:00Z"}`)}); err != nil {
		t.Fatal(err)
	}
	copyFile(t, path, filepath.Join(directory, "store.bak"))
	copyFile(t, HeadPath(path), filepath.Join(directory, "head.bak"))
	if _, err := taskStore.Merge([]Task{mustTask(t, `{"id":"b","updatedAt":"2026-08-22T11:00:00Z"}`)}); err != nil {
		t.Fatal(err)
	}
	clientStoreID := taskStore.StoreID()
	copyFile(t, filepath.Join(directory, "store.bak"), path)
	copyFile(t, filepath.Join(directory, "head.bak"), HeadPath(path))

	rotated, err := RotateIdentity(path)
	if err != nil {
		t.Fatal(err)
	}
	if rotated == clientStoreID {
		t.Fatal("rotate-store-id kept the old id")
	}
	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.StoreID() != rotated {
		t.Fatalf("server start did not keep the rotated id: %s, want %s", reopened.StoreID(), rotated)
	}
	merged, err := reopened.Merge(nil)
	if err != nil {
		t.Fatal(err)
	}
	if ids := taskIDs(t, merged); len(ids) != 1 || ids[0] != "a" {
		t.Fatalf("rotation changed data: %v", ids)
	}
}

func TestRotateIdentityRequiresExistingDataFile(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	if _, err := RotateIdentity(path); err == nil {
		t.Fatal("RotateIdentity created a data file at a wrong path")
	}
	if _, err := os.Stat(path); !os.IsNotExist(err) {
		t.Fatalf("data file exists after failed rotation: %v", err)
	}
}

func TestLegacyDataFileGetsPersistentStoreID(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	legacy := `{"version":5,"revision":1787905801123,"tasks":[{"id":"a","updatedAt":"2026-08-22T10:00:00Z"}]}` + "\n"
	if err := os.WriteFile(path, []byte(legacy), 0o600); err != nil {
		t.Fatal(err)
	}
	first, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if first.StoreID() == "" || first.Revision() != 1787905801123 {
		t.Fatalf("legacy open: id=%q revision=%d", first.StoreID(), first.Revision())
	}
	second, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if second.StoreID() != first.StoreID() {
		t.Fatalf("legacy store id not persisted: %s -> %s", first.StoreID(), second.StoreID())
	}
}

// writeLegacyFileOfSize writes a format-5 data file without a store ID, as the
// previous server wrote it, padded through the RSS document to exactly size
// bytes. Its 8,000 tasks stay under the 8 MiB task budget.
func writeLegacyFileOfSize(t *testing.T, path string, size int) {
	t.Helper()
	tasks := make([]json.RawMessage, 0, 8000)
	notes := strings.Repeat("n", 900)
	for index := 0; index < 8000; index++ {
		tasks = append(tasks, json.RawMessage(fmt.Sprintf(
			`{"id":"task-%05d","title":"t","notes":%q,"updatedAt":"2026-08-22T10:00:00Z","deletedAt":null}`, index, notes)))
	}
	build := func(padding int) []byte {
		rss := fmt.Sprintf(`{"updatedAt":"2026-08-22T10:00:00Z","subscriptions":[],"folders":[],"articleStates":[],"note":%q}`, strings.Repeat("r", padding))
		payload, err := json.Marshal(struct {
			Version  int               `json:"version"`
			Revision uint64            `json:"revision"`
			Tasks    []json.RawMessage `json:"tasks"`
			Pomodoro json.RawMessage   `json:"pomodoro"`
			RSS      json.RawMessage   `json:"rss"`
		}{5, 1787905801123, tasks, json.RawMessage(`{"updatedAt":"2026-08-22T10:00:00Z"}`), json.RawMessage(rss)})
		if err != nil {
			t.Fatal(err)
		}
		return append(payload, '\n')
	}
	base := len(build(0))
	if base > size {
		t.Fatalf("legacy fixture base %d exceeds %d", base, size)
	}
	payload := build(size - base)
	if len(payload) != size {
		t.Fatalf("legacy fixture is %d bytes, want %d", len(payload), size)
	}
	if err := os.WriteFile(path, payload, 0o600); err != nil {
		t.Fatal(err)
	}
}

// A data file the previous server accepted at the very limit must still open
// after the upgrade adds a store ID to it, and keep opening afterwards.
func TestLegacyFileAtSizeLimitUpgrades(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	writeLegacyFileOfSize(t, path, maxDiskFileSize)
	upgraded, err := Open(path)
	if err != nil {
		t.Fatalf("Open(legacy 10 MiB file) error = %v", err)
	}
	info, err := os.Stat(path)
	if err != nil {
		t.Fatal(err)
	}
	if info.Size() <= maxDiskFileSize {
		t.Fatalf("upgraded file is %d bytes; expected the store id to add to it", info.Size())
	}
	again, err := Open(path)
	if err != nil {
		t.Fatalf("Open(upgraded file) error = %v", err)
	}
	if again.StoreID() != upgraded.StoreID() || again.Revision() != 1787905801123 {
		t.Fatalf("reopen: id %s -> %s, revision %d", upgraded.StoreID(), again.StoreID(), again.Revision())
	}
	// Rotating again (a restore of this file) also has to fit.
	if _, err := RotateIdentity(path); err != nil {
		t.Fatalf("RotateIdentity(upgraded file) error = %v", err)
	}
	merged, err := again.Merge(nil)
	if err != nil || len(merged) != 8000 {
		t.Fatalf("Merge after upgrade = %d tasks, %v", len(merged), err)
	}
}

func TestOpenRejectsFileBeyondReadLimit(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	writeLegacyFileOfSize(t, path, maxDiskFileSize+diskReadHeadroom+1)
	if _, err := Open(path); err == nil {
		t.Fatal("Open accepted a data file beyond the read limit")
	}
}
