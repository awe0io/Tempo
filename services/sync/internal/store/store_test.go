package store

import (
	"context"
	"encoding/json"
	"errors"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"testing"
	"time"
)

func TestMergeUsesUpdatedAtAndPersistsTombstone(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nested", "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatalf("Open() error = %v", err)
	}

	live := mustTask(t, `{
      "id":"task-1","title":"new title","updatedAt":"2026-08-22T10:00:00Z","deletedAt":null
    }`)
	merged, err := taskStore.Merge([]Task{live})
	if err != nil {
		t.Fatalf("Merge(live) error = %v", err)
	}
	if len(merged) != 1 || titleOf(t, merged[0]) != "new title" {
		t.Fatalf("Merge(live) = %v", merged)
	}

	stale := mustTask(t, `{
      "id":"task-1","title":"stale title","updatedAt":"2026-08-22T09:00:00Z","deletedAt":null
    }`)
	merged, err = taskStore.Merge([]Task{stale})
	if err != nil {
		t.Fatalf("Merge(stale) error = %v", err)
	}
	if got := titleOf(t, merged[0]); got != "new title" {
		t.Fatalf("stale update won; title = %q", got)
	}

	tombstone := mustTask(t, `{
      "id":"task-1","title":"new title","updatedAt":"2026-08-22T11:00:00Z","deletedAt":"2026-08-22T11:00:00Z"
    }`)
	if _, err := taskStore.Merge([]Task{tombstone}); err != nil {
		t.Fatalf("Merge(tombstone) error = %v", err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatalf("Open(persisted) error = %v", err)
	}
	merged, err = reopened.Merge([]Task{stale})
	if err != nil {
		t.Fatalf("Merge(after reopen) error = %v", err)
	}
	if len(merged) != 1 {
		t.Fatalf("persisted task count = %d", len(merged))
	}
	var fields map[string]any
	if err := json.Unmarshal(merged[0], &fields); err != nil {
		t.Fatal(err)
	}
	if fields["deletedAt"] != "2026-08-22T11:00:00Z" {
		t.Fatalf("deletedAt tombstone was lost: %s", merged[0])
	}
	if _, err := os.Stat(path); err != nil {
		t.Fatalf("persisted file error = %v", err)
	}
}

func TestRevisionPersistsAcrossRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	before := taskStore.Revision()
	task := mustTask(t, `{"id":"revision","title":"persist","updatedAt":"2026-08-22T10:00:00Z","deletedAt":null}`)
	if _, err := taskStore.Merge([]Task{task}); err != nil {
		t.Fatal(err)
	}
	persisted := taskStore.Revision()
	if persisted <= before {
		t.Fatalf("revision did not advance: before=%d after=%d", before, persisted)
	}

	stateData, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var state diskState
	if err := json.Unmarshal(stateData, &state); err != nil {
		t.Fatal(err)
	}
	if state.Revision != persisted {
		t.Fatalf("disk revision=%d want=%d", state.Revision, persisted)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if reopened.Revision() < persisted {
		t.Fatalf("revision regressed after restart: got=%d want-at-least=%d", reopened.Revision(), persisted)
	}
}

func TestEqualTimestampKeepsServerCopy(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	first := mustTask(t, `{"id":"same","title":"first","updatedAt":"2026-08-22T10:00:00Z","deletedAt":null}`)
	second := mustTask(t, `{"id":"same","title":"second","updatedAt":"2026-08-22T10:00:00Z","deletedAt":null}`)
	if _, err := taskStore.Merge([]Task{first}); err != nil {
		t.Fatal(err)
	}
	merged, err := taskStore.Merge([]Task{second})
	if err != nil {
		t.Fatal(err)
	}
	if got := titleOf(t, merged[0]); got != "first" {
		t.Fatalf("equal timestamp changed server copy to %q", got)
	}
}

func TestEqualTimestampTombstoneWins(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	live := mustTask(t, `{"id":"same","title":"live","updatedAt":"2026-08-22T10:00:00Z","deletedAt":null}`)
	tombstone := mustTask(t, `{"id":"same","title":"live","updatedAt":"2026-08-22T10:00:00Z","deletedAt":"2026-08-22T10:00:00Z"}`)
	if _, err := taskStore.Merge([]Task{live}); err != nil {
		t.Fatal(err)
	}
	merged, err := taskStore.Merge([]Task{tombstone})
	if err != nil {
		t.Fatal(err)
	}
	var fields map[string]any
	if err := json.Unmarshal(merged[0], &fields); err != nil {
		t.Fatal(err)
	}
	if fields["deletedAt"] == nil {
		t.Fatalf("equal-time tombstone did not win: %s", merged[0])
	}
}

func TestParseTaskRejectsDeletedAtAfterUpdatedAt(t *testing.T) {
	_, err := ParseTask(json.RawMessage(`{
      "id":"task-1","updatedAt":"2026-08-22T10:00:00Z","deletedAt":"2026-08-22T10:00:01Z"
    }`))
	if err == nil {
		t.Fatal("ParseTask() accepted deletedAt later than updatedAt")
	}
}

func TestPomodoroMergePersistsNewestState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	first, err := ParsePomodoro(json.RawMessage(`{"mode":"focus","status":"running","updatedAt":"2026-08-22T10:00:00Z"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, merged, _, _, _, err := taskStore.MergeAll(nil, &first, nil, nil)
	if err != nil || !strings.Contains(string(merged), `"status":"running"`) {
		t.Fatalf("MergeAll(first) = %s, %v", merged, err)
	}

	stale, err := ParsePomodoro(json.RawMessage(`{"mode":"focus","status":"paused","updatedAt":"2026-08-22T09:00:00Z"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, merged, _, _, _, err = taskStore.MergeAll(nil, &stale, nil, nil)
	if err != nil || !strings.Contains(string(merged), `"status":"running"`) {
		t.Fatalf("stale pomodoro won: %s, %v", merged, err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_, merged, _, _, _, err = reopened.MergeAll(nil, nil, nil, nil)
	if err != nil || !strings.Contains(string(merged), `"status":"running"`) {
		t.Fatalf("persisted pomodoro lost: %s, %v", merged, err)
	}
}

func mustPomodoro(t *testing.T, raw string) *Pomodoro {
	t.Helper()
	parsed, err := ParsePomodoro(json.RawMessage(raw))
	if err != nil {
		t.Fatal(err)
	}
	return &parsed
}

func focusHistoryIDs(t *testing.T, raw json.RawMessage) []string {
	t.Helper()
	var document struct {
		FocusHistory []struct {
			ID string `json:"id"`
		} `json:"focusHistory"`
	}
	if err := json.Unmarshal(raw, &document); err != nil {
		t.Fatalf("decode pomodoro %s: %v", raw, err)
	}
	ids := make([]string, len(document.FocusHistory))
	for index, record := range document.FocusHistory {
		ids[index] = record.ID
	}
	return ids
}

// An offline device finishes a focus session, then another device writes a
// newer timer state. The stale upload must lose the timer state but keep the
// session record.
func TestPomodoroMergeKeepsFocusRecordsFromStaleDevice(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	mac := mustPomodoro(t, `{"status":"running","updatedAt":"2026-08-22T10:05:00Z","focusHistory":[{"id":"old","endedAt":"2026-08-21T09:00:00Z","durationSeconds":1500,"completed":true}]}`)
	if _, _, _, _, _, err := taskStore.MergeAll(nil, mac, nil, nil); err != nil {
		t.Fatal(err)
	}
	before := taskStore.Revision()

	phone := mustPomodoro(t, `{"status":"idle","updatedAt":"2026-08-22T10:00:00Z","focusHistory":[{"id":"offline","endedAt":"2026-08-22T10:00:00Z","durationSeconds":1500,"completed":true},{"id":"old","endedAt":"2026-08-21T09:00:00Z","durationSeconds":1500,"completed":true}]}`)
	_, merged, _, _, _, err := taskStore.MergeAll(nil, phone, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(merged), `"status":"running"`) || !strings.Contains(string(merged), `"updatedAt":"2026-08-22T10:05:00Z"`) {
		t.Fatalf("stale timer state won: %s", merged)
	}
	if got := focusHistoryIDs(t, merged); strings.Join(got, ",") != "offline,old" {
		t.Fatalf("focus history = %v, want [offline old]", got)
	}
	if taskStore.Revision() <= before {
		t.Fatal("adding a focus record must advance the revision so other devices pull it")
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_, persisted, _, _, _, err := reopened.MergeAll(nil, nil, nil, nil)
	if err != nil || strings.Join(focusHistoryIDs(t, persisted), ",") != "offline,old" {
		t.Fatalf("persisted focus history lost: %s, %v", persisted, err)
	}
}

// A newer upload that lacks records the server already holds must not erase them.
func TestPomodoroMergeNewerStateKeepsServerFocusRecords(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	first := mustPomodoro(t, `{"status":"idle","updatedAt":"2026-08-22T10:00:00Z","focusHistory":[{"id":"a","endedAt":"2026-08-22T09:00:00Z","durationSeconds":60,"completed":true}]}`)
	if _, _, _, _, _, err := taskStore.MergeAll(nil, first, nil, nil); err != nil {
		t.Fatal(err)
	}
	newer := mustPomodoro(t, `{"status":"running","updatedAt":"2026-08-22T11:00:00Z","focusHistory":[]}`)
	_, merged, _, _, _, err := taskStore.MergeAll(nil, newer, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(merged), `"status":"running"`) {
		t.Fatalf("newer timer state lost: %s", merged)
	}
	if got := focusHistoryIDs(t, merged); strings.Join(got, ",") != "a" {
		t.Fatalf("focus history = %v, want [a]", got)
	}
}

// Re-sending a stale document whose records are already known must not touch
// the stored bytes or advance the revision; otherwise every client poll would
// wake every other client.
func TestPomodoroMergeIsIdempotentForKnownFocusRecords(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	current := `{"status":"running","updatedAt":"2026-08-22T11:00:00Z","focusHistory":[{"id":"a","endedAt":"2026-08-22T09:00:00Z","durationSeconds":60,"completed":true}]}`
	if _, _, _, _, _, err := taskStore.MergeAll(nil, mustPomodoro(t, current), nil, nil); err != nil {
		t.Fatal(err)
	}
	before := taskStore.Revision()
	stale := mustPomodoro(t, `{"status":"idle","updatedAt":"2026-08-22T10:00:00Z","focusHistory":[{"id":"a","endedAt":"2026-08-22T09:00:00Z","durationSeconds":60,"completed":true}]}`)
	for range 3 {
		_, merged, _, _, _, err := taskStore.MergeAll(nil, stale, nil, nil)
		if err != nil {
			t.Fatal(err)
		}
		if string(merged) != current {
			t.Fatalf("stored pomodoro rewritten: %s", merged)
		}
	}
	if taskStore.Revision() != before {
		t.Fatalf("revision advanced from %d to %d without new data", before, taskStore.Revision())
	}
}

// Records written by older Windows builds may carry an empty id; they are
// matched by end time and duration so they are neither lost nor duplicated.
func TestPomodoroMergeMatchesFocusRecordsWithoutID(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	first := mustPomodoro(t, `{"updatedAt":"2026-08-22T11:00:00Z","focusHistory":[{"id":"","endedAt":"2026-08-22T09:00:00Z","durationSeconds":60,"completed":true}]}`)
	if _, _, _, _, _, err := taskStore.MergeAll(nil, first, nil, nil); err != nil {
		t.Fatal(err)
	}
	stale := mustPomodoro(t, `{"updatedAt":"2026-08-22T10:00:00Z","focusHistory":[{"id":"","endedAt":"2026-08-22T09:00:00.000Z","durationSeconds":60,"completed":true},{"id":"","endedAt":"2026-08-22T08:00:00Z","durationSeconds":60,"completed":true}]}`)
	_, merged, _, _, _, err := taskStore.MergeAll(nil, stale, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if got := len(focusHistoryIDs(t, merged)); got != 2 {
		t.Fatalf("focus history has %d records, want 2: %s", got, merged)
	}
}

func TestPomodoroMergeCapsFocusHistory(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	base := time.Date(2026, 8, 22, 0, 0, 0, 0, time.UTC)
	records := func(prefix string, count int, offset time.Duration) string {
		parts := make([]string, count)
		for index := range parts {
			endedAt := base.Add(offset - time.Duration(index)*time.Minute).Format(time.RFC3339)
			parts[index] = `{"id":"` + prefix + strconv.Itoa(index) + `","endedAt":"` + endedAt + `","durationSeconds":60,"completed":true}`
		}
		return strings.Join(parts, ",")
	}
	full := mustPomodoro(t, `{"updatedAt":"2026-08-22T11:00:00Z","focusHistory":[`+records("s", maxFocusHistory, 0)+`]}`)
	if _, _, _, _, _, err := taskStore.MergeAll(nil, full, nil, nil); err != nil {
		t.Fatal(err)
	}
	before := taskStore.Revision()

	// Older than everything kept: nothing survives the cap, nothing changes.
	ancient := mustPomodoro(t, `{"updatedAt":"2026-08-22T10:00:00Z","focusHistory":[`+records("x", 2, -24*time.Hour)+`]}`)
	_, merged, _, _, _, err := taskStore.MergeAll(nil, ancient, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	if taskStore.Revision() != before || len(focusHistoryIDs(t, merged)) != maxFocusHistory {
		t.Fatalf("ancient records changed the store (revision %d -> %d)", before, taskStore.Revision())
	}

	// Newer than everything kept: it survives and the oldest record drops out.
	recent := mustPomodoro(t, `{"updatedAt":"2026-08-22T10:00:00Z","focusHistory":[`+records("n", 1, time.Hour)+`]}`)
	_, merged, _, _, _, err = taskStore.MergeAll(nil, recent, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	ids := focusHistoryIDs(t, merged)
	if len(ids) != maxFocusHistory || ids[0] != "n0" || ids[len(ids)-1] != "s"+strconv.Itoa(maxFocusHistory-2) {
		t.Fatalf("capped history = first %q last %q (len %d)", ids[0], ids[len(ids)-1], len(ids))
	}
}

func TestRSSMergePersistsNewestState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	first, err := ParseRSS(json.RawMessage(`{"subscriptions":[],"folders":[],"articleStates":[],"updatedAt":"2026-08-25T01:00:00Z"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, _, merged, _, _, err := taskStore.MergeAll(nil, nil, &first, nil)
	if err != nil || !strings.Contains(string(merged), `"2026-08-25T01:00:00Z"`) {
		t.Fatalf("MergeAll(first RSS) = %s, %v", merged, err)
	}

	stale, err := ParseRSS(json.RawMessage(`{"subscriptions":[],"folders":[],"articleStates":[],"updatedAt":"2026-08-25T00:59:00Z"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, _, merged, _, _, err = taskStore.MergeAll(nil, nil, &stale, nil)
	if err != nil || !strings.Contains(string(merged), `"2026-08-25T01:00:00Z"`) {
		t.Fatalf("stale RSS won: %s, %v", merged, err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_, _, merged, _, _, err = reopened.MergeAll(nil, nil, nil, nil)
	if err != nil || !strings.Contains(string(merged), `"2026-08-25T01:00:00Z"`) {
		t.Fatalf("persisted RSS lost: %s, %v", merged, err)
	}
}

func TestWorkspaceMergePersistsNewestState(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	taskStore, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	first, err := ParseWorkspace(json.RawMessage(`{"schema":1,"data":{"events":{}},"updatedAt":"2026-08-25T01:00:00Z"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, merged, _, err := taskStore.MergeAll(nil, nil, nil, &first)
	if err != nil || !strings.Contains(string(merged), `"2026-08-25T01:00:00Z"`) {
		t.Fatalf("MergeAll(first workspace) = %s, %v", merged, err)
	}

	stale, err := ParseWorkspace(json.RawMessage(`{"schema":1,"data":{"events":{"stale":[]}},"updatedAt":"2026-08-25T00:59:00Z"}`))
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, merged, _, err = taskStore.MergeAll(nil, nil, nil, &stale)
	if err != nil || strings.Contains(string(merged), `"stale"`) {
		t.Fatalf("stale workspace won: %s, %v", merged, err)
	}

	reopened, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	_, _, _, merged, _, err = reopened.MergeAll(nil, nil, nil, nil)
	if err != nil || !strings.Contains(string(merged), `"2026-08-25T01:00:00Z"`) {
		t.Fatalf("persisted workspace lost: %s, %v", merged, err)
	}
}

func TestWaitForChangeWakesAfterMerge(t *testing.T) {
	taskStore, err := Open(filepath.Join(t.TempDir(), "store.json"))
	if err != nil {
		t.Fatal(err)
	}
	before := taskStore.Revision()
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	woke := make(chan uint64, 1)
	go func() { woke <- taskStore.WaitForChange(ctx, before) }()

	task := mustTask(t, `{"id":"wake","title":"wake","updatedAt":"2026-08-23T08:00:00Z","deletedAt":null}`)
	if _, err := taskStore.Merge([]Task{task}); err != nil {
		t.Fatal(err)
	}
	select {
	case revision := <-woke:
		if revision <= before {
			t.Fatalf("revision did not advance: before=%d after=%d", before, revision)
		}
	case <-time.After(time.Second):
		t.Fatal("WaitForChange did not wake after merge")
	}
}

func TestCapacityLimitsTaskCountAndJSONSize(t *testing.T) {
	tasks := make(map[string]Task, maxStoredTasks+1)
	for index := 0; index <= maxStoredTasks; index++ {
		id := strconv.Itoa(index)
		tasks[id] = Task{JSON: json.RawMessage(`{}`)}
	}
	if err := validateCapacity(tasks); !errors.Is(err, ErrCapacityExceeded) {
		t.Fatalf("task count error = %v", err)
	}

	tasks = map[string]Task{
		"large": {JSON: json.RawMessage(strings.Repeat("x", maxStoredJSONSize+1))},
	}
	if err := validateCapacity(tasks); !errors.Is(err, ErrCapacityExceeded) {
		t.Fatalf("JSON size error = %v", err)
	}
}

func TestOpenRejectsCorruptData(t *testing.T) {
	path := filepath.Join(t.TempDir(), "store.json")
	if err := os.WriteFile(path, []byte(`{"version":1,"tasks":[{"id":"missing-time"}]}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := Open(path); err == nil {
		t.Fatal("Open() accepted invalid stored task")
	}
}

func mustTask(t *testing.T, raw string) Task {
	t.Helper()
	task, err := ParseTask(json.RawMessage(raw))
	if err != nil {
		t.Fatalf("ParseTask() error = %v", err)
	}
	return task
}

func titleOf(t *testing.T, raw json.RawMessage) string {
	t.Helper()
	var fields struct {
		Title string `json:"title"`
	}
	if err := json.Unmarshal(raw, &fields); err != nil {
		t.Fatalf("decode task title: %v", err)
	}
	return fields.Title
}
