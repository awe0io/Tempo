package store

import (
	"fmt"
	"path/filepath"
	"sort"
	"testing"
	"time"
)

const day = 24 * time.Hour

// clock is a settable time source for retention tests.
type clock struct{ now time.Time }

func (c *clock) Now() time.Time { return c.now }

func openWithRetention(t *testing.T, path string, c *clock, retention time.Duration) *Store {
	t.Helper()
	s, err := OpenWithOptions(path, Options{TombstoneRetention: retention, Now: c.Now})
	if err != nil {
		t.Fatal(err)
	}
	return s
}

func at(c *clock, offset time.Duration) string {
	return c.now.Add(offset).UTC().Format(time.RFC3339Nano)
}

func liveTask(t *testing.T, id, updatedAt string) Task {
	return mustTask(t, fmt.Sprintf(`{"id":%q,"title":%q,"updatedAt":%q,"deletedAt":null}`, id, id, updatedAt))
}

func deletedTask(t *testing.T, id, updatedAt string) Task {
	return mustTask(t, fmt.Sprintf(`{"id":%q,"title":%q,"updatedAt":%q,"deletedAt":%q}`, id, id, updatedAt, updatedAt))
}

func syncIDs(t *testing.T, s *Store, incoming ...Task) ([]string, MergeResult) {
	t.Helper()
	result, err := s.Sync(incoming, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	ids := taskIDs(t, result.Tasks)
	sort.Strings(ids)
	return ids, result
}

func TestTombstonesOutsideRetentionArePurged(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	oldDelete := at(c, -200*day)
	ids, result := syncIDs(t, s,
		deletedTask(t, "old-delete", oldDelete),
		deletedTask(t, "recent-delete", at(c, -10*day)),
		liveTask(t, "old-live", at(c, -400*day)),
	)
	if fmt.Sprint(ids) != "[old-live recent-delete]" {
		t.Fatalf("tasks after purge = %v", ids)
	}
	if got := result.TombstoneHorizon.Format(time.RFC3339Nano); got != oldDelete {
		t.Fatalf("horizon = %s, want %s", got, oldDelete)
	}
	// Time passes: the recent tombstone ages out at the next sync.
	c.now = c.now.Add(171 * day)
	ids, result = syncIDs(t, s)
	if fmt.Sprint(ids) != "[old-live]" {
		t.Fatalf("tasks after second purge = %v", ids)
	}
	if !result.TombstoneHorizon.After(time.Date(2027, 5, 1, 0, 0, 0, 0, time.UTC)) {
		t.Fatalf("horizon did not advance: %s", result.TombstoneHorizon)
	}
}

// A device that missed the delete and comes back after the tombstone was
// purged must not bring the task back, whether it uploads an unchanged copy
// (an older client re-uploading everything) or an edit older than the delete.
func TestPurgedTaskIsNotResurrectedByStaleCopy(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	created := at(c, -300*day)
	staleEdit := at(c, -250*day)
	if _, err := s.Merge([]Task{liveTask(t, "a", created)}); err != nil {
		t.Fatal(err)
	}
	syncIDs(t, s, deletedTask(t, "a", at(c, -200*day)))
	before := s.Revision()

	ids, _ := syncIDs(t, s, liveTask(t, "a", created))
	if len(ids) != 0 {
		t.Fatalf("unchanged stale copy resurrected the task: %v", ids)
	}
	ids, _ = syncIDs(t, s, liveTask(t, "a", staleEdit))
	if len(ids) != 0 {
		t.Fatalf("edit older than the delete resurrected the task: %v", ids)
	}
	if s.Revision() != before {
		t.Fatalf("ignored uploads changed the revision %d -> %d", before, s.Revision())
	}
}

// Last-write-wins still holds across a purge: an edit made after the delete
// (and so after the horizon) wins, exactly as it would against the tombstone.
func TestEditNewerThanHorizonIsKept(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, deletedTask(t, "a", at(c, -200*day)))
	ids, _ := syncIDs(t, s, liveTask(t, "a", at(c, -1*day)), liveTask(t, "new", at(c, -1*day)))
	if fmt.Sprint(ids) != "[a new]" {
		t.Fatalf("newer edit or new task was dropped: %v", ids)
	}
}

func TestTombstoneAtOrBeforeHorizonIsNotStored(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	_, result := syncIDs(t, s, deletedTask(t, "a", at(c, -200*day)))
	before := s.Revision()
	// A device re-uploading its old tombstones (after a restore) does not
	// fill the store with them again.
	ids, _ := syncIDs(t, s, deletedTask(t, "b", result.TombstoneHorizon.Format(time.RFC3339Nano)))
	if len(ids) != 0 || s.Revision() != before {
		t.Fatalf("tombstone at the horizon stored: %v, revision %d -> %d", ids, before, s.Revision())
	}
}

// Moving to a new, empty server: nothing was ever purged there, so old
// tasks are accepted however long ago they changed.
func TestFreshStoreAcceptsOldTasks(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	ids, result := syncIDs(t, s, liveTask(t, "ancient", at(c, -1000*day)))
	if fmt.Sprint(ids) != "[ancient]" || !result.TombstoneHorizon.IsZero() {
		t.Fatalf("fresh store dropped an old task: %v horizon=%s", ids, result.TombstoneHorizon)
	}
}

// A late tombstone that is already outside the window still deletes the live
// task; it is then purged at once and the horizon covers it.
func TestLateOldTombstoneDeletesAndPurges(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, liveTask(t, "a", at(c, -300*day)))
	ids, result := syncIDs(t, s, deletedTask(t, "a", at(c, -250*day)))
	if len(ids) != 0 || result.TombstoneHorizon.Format(time.RFC3339Nano) != at(c, -250*day) {
		t.Fatalf("late tombstone: tasks %v horizon %s", ids, result.TombstoneHorizon)
	}
}

func TestPurgeAtOpenAndHorizonPersist(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	path := filepath.Join(t.TempDir(), "store.json")
	s := openWithRetention(t, path, c, 180*day)
	deletedAt := at(c, -100*day)
	syncIDs(t, s, deletedTask(t, "a", deletedAt), liveTask(t, "b", at(c, -100*day)))
	revision := s.Revision()

	c.now = c.now.Add(100 * day) // the server was stopped meanwhile
	reopened := openWithRetention(t, path, c, 180*day)
	if got := reopened.TombstoneHorizon().Format(time.RFC3339Nano); got != deletedAt {
		t.Fatalf("horizon after open = %s, want %s", got, deletedAt)
	}
	if reopened.Revision() != revision+1 {
		t.Fatalf("purge at open revision = %d, want %d", reopened.Revision(), revision+1)
	}
	again := openWithRetention(t, path, c, 180*day)
	if again.TombstoneHorizon() != reopened.TombstoneHorizon() || again.StoreID() != reopened.StoreID() {
		t.Fatal("horizon or store id not persisted")
	}
	ids, _ := syncIDs(t, again)
	if fmt.Sprint(ids) != "[b]" {
		t.Fatalf("tasks after reopen = %v", ids)
	}
}

func TestZeroRetentionKeepsTombstones(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 0)
	ids, result := syncIDs(t, s, deletedTask(t, "a", at(c, -1000*day)))
	if fmt.Sprint(ids) != "[a]" || !result.TombstoneHorizon.IsZero() {
		t.Fatalf("retention 0 purged: %v horizon=%s", ids, result.TombstoneHorizon)
	}
}

// Restore and purge together: the backup was taken after a purge, a task was
// deleted and another created after the backup, then the backup is restored
// and a device uploads everything it has (the store ID changed). Tasks the
// backup purged stay gone, newer work comes back, and the newer delete wins.
func TestRestoreFullUploadRespectsHorizon(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	directory := t.TempDir()
	path := filepath.Join(directory, "store.json")
	s := openWithRetention(t, path, c, 180*day)
	syncIDs(t, s,
		liveTask(t, "kept", at(c, -300*day)),
		deletedTask(t, "purged", at(c, -200*day)),
		liveTask(t, "deleted-later", at(c, -300*day)),
	)
	copyFile(t, path, filepath.Join(directory, "backup.json"))
	clientStoreID := s.StoreID()
	syncIDs(t, s, deletedTask(t, "deleted-later", at(c, -1*day)), liveTask(t, "created-later", at(c, -1*day)))

	copyFile(t, filepath.Join(directory, "backup.json"), path)
	restored := openWithRetention(t, path, c, 180*day)
	if restored.StoreID() == clientStoreID {
		t.Fatal("restore not detected")
	}
	// The device's full upload: a stale live copy of the purged task (it never
	// learned of the delete), its tombstone for deleted-later, its new task.
	ids, _ := syncIDs(t, restored,
		liveTask(t, "kept", at(c, -300*day)),
		liveTask(t, "purged", at(c, -400*day)),
		deletedTask(t, "deleted-later", at(c, -1*day)),
		liveTask(t, "created-later", at(c, -1*day)),
	)
	if fmt.Sprint(ids) != "[created-later deleted-later kept]" {
		t.Fatalf("after restore and full upload = %v", ids)
	}
	result, err := restored.Sync(nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	for _, raw := range result.Tasks {
		task, err := ParseTask(raw)
		if err != nil {
			t.Fatal(err)
		}
		if task.ID == "deleted-later" && task.DeletedAt == nil {
			t.Fatal("delete made after the backup was lost")
		}
	}
}
