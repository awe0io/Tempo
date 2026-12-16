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

func syncIDs(t *testing.T, s *Store, incoming ...Task) []string {
	t.Helper()
	result, err := s.Sync(incoming, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	ids := taskIDs(t, result.Tasks)
	sort.Strings(ids)
	return ids
}

func purgedAt(t *testing.T, s *Store, id string) (string, bool) {
	t.Helper()
	found := s.PurgedTombstones([]string{id})
	updatedAt, ok := found[id]
	return updatedAt.Format(time.RFC3339Nano), ok
}

func TestTombstonesOutsideRetentionArePurgedAndRemembered(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	oldDelete := at(c, -200*day)
	ids := syncIDs(t, s,
		deletedTask(t, "old-delete", oldDelete),
		deletedTask(t, "recent-delete", at(c, -10*day)),
		liveTask(t, "old-live", at(c, -400*day)),
	)
	if fmt.Sprint(ids) != "[old-live recent-delete]" {
		t.Fatalf("tasks after purge = %v", ids)
	}
	if got, ok := purgedAt(t, s, "old-delete"); !ok || got != oldDelete {
		t.Fatalf("purged record = %s %v, want %s", got, ok, oldDelete)
	}
	if _, ok := purgedAt(t, s, "recent-delete"); ok {
		t.Fatal("held tombstone reported as purged")
	}
	if _, ok := purgedAt(t, s, "never-existed"); ok {
		t.Fatal("unknown id reported as purged")
	}
	c.now = c.now.Add(171 * day)
	if ids := syncIDs(t, s); fmt.Sprint(ids) != "[old-live]" {
		t.Fatalf("tasks after second purge = %v", ids)
	}
}

// A device that missed the delete and comes back after the tombstone was
// purged cannot bring the task back, whether it uploads an unchanged copy (an
// older client re-uploading everything) or an edit older than the delete.
func TestPurgedTaskIsNotResurrectedByStaleCopy(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	created := at(c, -300*day)
	syncIDs(t, s, liveTask(t, "a", created))
	syncIDs(t, s, deletedTask(t, "a", at(c, -200*day)))
	before := s.Revision()

	for _, stale := range []string{created, at(c, -250*day), at(c, -200*day)} {
		if ids := syncIDs(t, s, liveTask(t, "a", stale)); len(ids) != 0 {
			t.Fatalf("copy at %s resurrected the task: %v", stale, ids)
		}
	}
	if s.Revision() != before {
		t.Fatalf("ignored uploads changed the revision %d -> %d", before, s.Revision())
	}
}

// Exact last-write-wins across a purge: an edit made after the delete wins,
// however old, as it would against the tombstone; the record is then gone.
func TestEditNewerThanPurgedDeleteWins(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, deletedTask(t, "a", at(c, -300*day)))
	// Older than the retention window, but after the delete.
	if ids := syncIDs(t, s, liveTask(t, "a", at(c, -250*day))); fmt.Sprint(ids) != "[a]" {
		t.Fatalf("edit after the delete was dropped: %v", ids)
	}
	if _, ok := purgedAt(t, s, "a"); ok {
		t.Fatal("resurrected task still reported as purged")
	}
}

// Upgrade path 2 from review: an older client hands the server an old task it
// created long ago and never uploaded. The server must store it (it was never
// deleted), not answer 200 without it.
func TestOldNeverUploadedTaskIsAccepted(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, deletedTask(t, "other", at(c, -200*day))) // purging has started
	if ids := syncIDs(t, s, liveTask(t, "b", at(c, -400*day))); fmt.Sprint(ids) != "[b]" {
		t.Fatalf("old never-uploaded task was not stored: %v", ids)
	}
}

// Upgrade path 1 from review: an offline edit older than a delete made on
// another device, uploaded after the tombstone was purged, loses.
func TestOfflineEditOlderThanPurgedDeleteLoses(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, liveTask(t, "a", at(c, -400*day)))
	offlineEdit := at(c, -300*day)
	syncIDs(t, s, deletedTask(t, "a", at(c, -250*day)))
	if ids := syncIDs(t, s, liveTask(t, "a", offlineEdit)); len(ids) != 0 {
		t.Fatalf("offline edit older than the delete resurrected the task: %v", ids)
	}
	if got, ok := purgedAt(t, s, "a"); !ok || got != at(c, -250*day) {
		t.Fatalf("purged record for the client to apply = %s %v", got, ok)
	}
}

func TestOldTombstoneForPurgedIDIsNotStoredAgain(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, deletedTask(t, "a", at(c, -200*day)))
	before := s.Revision()
	if ids := syncIDs(t, s, deletedTask(t, "a", at(c, -200*day))); len(ids) != 0 || s.Revision() != before {
		t.Fatalf("re-uploaded tombstone stored again: %v, revision %d -> %d", ids, before, s.Revision())
	}
}

func TestLateOldTombstoneDeletesAndPurges(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, liveTask(t, "a", at(c, -300*day)))
	if ids := syncIDs(t, s, deletedTask(t, "a", at(c, -250*day))); len(ids) != 0 {
		t.Fatalf("late tombstone did not delete: %v", ids)
	}
	if _, ok := purgedAt(t, s, "a"); !ok {
		t.Fatal("late tombstone not remembered")
	}
}

func TestPurgeAtOpenAndRecordPersist(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	path := filepath.Join(t.TempDir(), "store.json")
	s := openWithRetention(t, path, c, 180*day)
	deletedAt := at(c, -100*day)
	syncIDs(t, s, deletedTask(t, "a", deletedAt), liveTask(t, "b", at(c, -100*day)))
	revision := s.Revision()

	c.now = c.now.Add(100 * day) // the server was stopped meanwhile
	reopened := openWithRetention(t, path, c, 180*day)
	if reopened.Revision() != revision+1 {
		t.Fatalf("purge at open revision = %d, want %d", reopened.Revision(), revision+1)
	}
	again := openWithRetention(t, path, c, 180*day)
	if got, ok := purgedAt(t, again, "a"); !ok || got != deletedAt {
		t.Fatalf("purged record not persisted: %s %v", got, ok)
	}
	if again.StoreID() != reopened.StoreID() {
		t.Fatal("store id changed")
	}
	if ids := syncIDs(t, again); fmt.Sprint(ids) != "[b]" {
		t.Fatalf("tasks after reopen = %v", ids)
	}
}

func TestZeroRetentionKeepsTombstones(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 0)
	if ids := syncIDs(t, s, deletedTask(t, "a", at(c, -1000*day))); fmt.Sprint(ids) != "[a]" {
		t.Fatalf("retention 0 purged: %v", ids)
	}
}

func TestPurgedRecordIsCappedOldestFirst(t *testing.T) {
	set := purgedSet{}
	base := time.Date(2020, 1, 1, 0, 0, 0, 0, time.UTC)
	for index := 0; index < maxPurgedTombstones+3; index++ {
		set.remember(fmt.Sprintf("task-%d", index), base.Add(time.Duration(index)*time.Second))
	}
	if dropped := set.trim(); dropped != 3 || len(set) != maxPurgedTombstones {
		t.Fatalf("trim dropped %d, %d left", dropped, len(set))
	}
	for index := 0; index < 3; index++ {
		if _, ok := set.lookup(fmt.Sprintf("task-%d", index)); ok {
			t.Fatalf("oldest record task-%d kept", index)
		}
	}
	decoded, err := decodePurged(set.encode())
	if err != nil || len(decoded) != len(set) {
		t.Fatalf("round trip: %d records, %v", len(decoded), err)
	}
	if got, _ := decoded.lookup("task-10"); !got.Equal(base.Add(10 * time.Second)) {
		t.Fatalf("round trip time = %s", got)
	}
}

// Restore and purge together: the backup was taken after a purge, a task was
// deleted and another created after the backup, then the backup is restored
// and a device uploads everything it has (the store ID changed). The purged
// task stays gone, newer work comes back, and the newer delete wins.
func TestRestoreFullUploadKeepsPurgedDeletes(t *testing.T) {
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
	ids := syncIDs(t, restored,
		liveTask(t, "kept", at(c, -300*day)),
		liveTask(t, "purged", at(c, -400*day)), // stale copy on a device that missed the delete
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

// Times the protocol accepts outside the Unix-nanosecond range (before 1678,
// after 2262) and before 1970 are remembered exactly, including when the id
// was not in the record yet.
func TestPurgedRecordKeepsAnyRFC3339Time(t *testing.T) {
	for _, text := range []string{
		"0001-01-01T00:00:00.000000001Z",
		"1969-12-31T23:59:59.999999999Z",
		"1970-01-01T00:00:00Z",
		"9999-12-31T23:59:59.999999999Z",
	} {
		value, err := time.Parse(time.RFC3339Nano, text)
		if err != nil {
			t.Fatal(err)
		}
		set := purgedSet{}
		set.remember("a", value)
		decoded, err := decodePurged(set.encode())
		if err != nil {
			t.Fatal(err)
		}
		got, ok := decoded.lookup("a")
		if !ok || !got.Equal(value) {
			t.Fatalf("%s remembered as %s (found %v)", text, got, ok)
		}
		set.remember("a", value.Add(-time.Nanosecond))
		if kept, _ := set.lookup("a"); !kept.Equal(value) {
			t.Fatalf("older time replaced %s with %s", text, kept)
		}
	}
}

func TestPurgedTaskBefore1970StillBlocksStaleCopy(t *testing.T) {
	c := &clock{now: time.Date(2027, 6, 1, 0, 0, 0, 0, time.UTC)}
	s := openWithRetention(t, filepath.Join(t.TempDir(), "store.json"), c, 180*day)
	syncIDs(t, s, deletedTask(t, "old", "1969-07-20T20:17:40Z"))
	if _, ok := purgedAt(t, s, "old"); !ok {
		t.Fatal("pre-1970 tombstone not remembered")
	}
	if ids := syncIDs(t, s, liveTask(t, "old", "1969-07-20T20:17:39Z")); len(ids) != 0 {
		t.Fatalf("stale pre-1970 copy resurrected the task: %v", ids)
	}
}
