package store

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	diskFormatVersion = 5
	oldestDiskVersion = 1
	maxStoredTasks    = 20_000
	maxStoredJSONSize = 8 << 20
	maxDiskFileSize   = 10 << 20
	// A write may exceed maxDiskFileSize by this much so header fields added
	// by a newer server (storeId) never push a file an older server accepted
	// over the limit; reads allow more, for fields added later still.
	diskWriteHeadroom = 4 << 10
	diskReadHeadroom  = 64 << 10
	readinessCacheTTL = 10 * time.Second
	// maxFocusHistory matches the cap every client applies locally.
	maxFocusHistory = 730
)

var ErrCapacityExceeded = errors.New("sync store capacity exceeded")

// Task keeps the complete client JSON document so adding TaskItem fields does
// not require a server migration. Only the sync metadata is interpreted here.
type Task struct {
	ID        string
	UpdatedAt time.Time
	DeletedAt *time.Time
	JSON      json.RawMessage
}

type taskMetadata struct {
	ID        string  `json:"id"`
	UpdatedAt string  `json:"updatedAt"`
	DeletedAt *string `json:"deletedAt"`
}

// Pomodoro keeps the complete timer document and uses the same last-write-wins
// rule as tasks. It is a singleton because one account has one active timer.
type Pomodoro struct {
	UpdatedAt time.Time
	JSON      json.RawMessage
}

type pomodoroMetadata struct {
	UpdatedAt string `json:"updatedAt"`
}

// RSS keeps the synchronized subscription/read-state document. Its lists
// (subscriptions, folders, articleStates) are merged item by item, each item
// last-write-wins by its own updatedAt, so devices editing different feeds or
// articles never overwrite each other. See mergeRSS.
type RSS struct {
	UpdatedAt time.Time
	JSON      json.RawMessage
}

type rssMetadata struct {
	UpdatedAt string `json:"updatedAt"`
}

func ParseRSS(raw json.RawMessage) (RSS, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return RSS{}, errors.New("rss must be a JSON object")
	}
	var metadata rssMetadata
	if err := json.Unmarshal(trimmed, &metadata); err != nil {
		return RSS{}, fmt.Errorf("decode rss: %w", err)
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, metadata.UpdatedAt)
	if err != nil {
		return RSS{}, fmt.Errorf("invalid rss updatedAt: %w", err)
	}
	return RSS{UpdatedAt: updatedAt.UTC(), JSON: append(json.RawMessage(nil), trimmed...)}, nil
}

func ParsePomodoro(raw json.RawMessage) (Pomodoro, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return Pomodoro{}, errors.New("pomodoro must be a JSON object")
	}
	var metadata pomodoroMetadata
	if err := json.Unmarshal(trimmed, &metadata); err != nil {
		return Pomodoro{}, fmt.Errorf("decode pomodoro: %w", err)
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, metadata.UpdatedAt)
	if err != nil {
		return Pomodoro{}, fmt.Errorf("invalid pomodoro updatedAt: %w", err)
	}
	return Pomodoro{
		UpdatedAt: updatedAt.UTC(),
		JSON:      append(json.RawMessage(nil), trimmed...),
	}, nil
}

// ParseTask validates the fields needed by the merge algorithm while retaining
// all of the original TaskItem fields.
func ParseTask(raw json.RawMessage) (Task, error) {
	trimmed := bytes.TrimSpace(raw)
	if len(trimmed) == 0 || trimmed[0] != '{' {
		return Task{}, errors.New("task must be a JSON object")
	}

	var metadata taskMetadata
	if err := json.Unmarshal(trimmed, &metadata); err != nil {
		return Task{}, fmt.Errorf("decode task: %w", err)
	}
	if strings.TrimSpace(metadata.ID) == "" {
		return Task{}, errors.New("task id is required")
	}
	if len(metadata.ID) > 256 {
		return Task{}, errors.New("task id is too long")
	}
	if metadata.UpdatedAt == "" {
		return Task{}, errors.New("task updatedAt is required")
	}
	updatedAt, err := time.Parse(time.RFC3339Nano, metadata.UpdatedAt)
	if err != nil {
		return Task{}, fmt.Errorf("invalid task updatedAt: %w", err)
	}

	var deletedAt *time.Time
	if metadata.DeletedAt != nil {
		parsed, err := time.Parse(time.RFC3339Nano, *metadata.DeletedAt)
		if err != nil {
			return Task{}, fmt.Errorf("invalid task deletedAt: %w", err)
		}
		if parsed.After(updatedAt) {
			return Task{}, errors.New("task deletedAt must not be later than updatedAt")
		}
		deletedAt = &parsed
	}

	return Task{
		ID:        metadata.ID,
		UpdatedAt: updatedAt.UTC(),
		DeletedAt: deletedAt,
		JSON:      append(json.RawMessage(nil), trimmed...),
	}, nil
}

type diskState struct {
	Version  int    `json:"version"`
	StoreID  string `json:"storeId,omitempty"`
	Revision uint64 `json:"revision,omitempty"`
	// TombstoneHorizon is the newest updatedAt among purged tombstones.
	TombstoneHorizon string            `json:"tombstoneHorizon,omitempty"`
	Tasks            []json.RawMessage `json:"tasks"`
	Pomodoro         json.RawMessage   `json:"pomodoro,omitempty"`
	RSS              json.RawMessage   `json:"rss,omitempty"`
	// Workspace held the removed Android client's document. Old data files may
	// still carry it; it is read and dropped on the next write.
	Workspace json.RawMessage `json:"workspace,omitempty"`
}

// Store serializes merges so the file and the in-memory snapshot always move
// forward together.
type Store struct {
	mu                 sync.Mutex
	path               string
	tasks              map[string]Task
	pomodoro           *Pomodoro
	rss                *RSS
	needsDirectorySync bool
	readinessMu        sync.Mutex
	readinessCheckedAt time.Time
	readinessErr       error
	revision           uint64
	storeID            string
	horizon            time.Time
	retention          time.Duration
	now                func() time.Time
	changed            chan struct{}
}

// Options tunes a store. The zero value keeps every tombstone.
type Options struct {
	// TombstoneRetention is how long a deleted task's tombstone is kept after
	// its last change. Zero keeps tombstones forever.
	TombstoneRetention time.Duration
	// Now replaces the clock in tests.
	Now func() time.Time
}

// MergeResult is the state after a merge, as returned to the client.
type MergeResult struct {
	Tasks    []json.RawMessage
	Pomodoro json.RawMessage
	RSS      json.RawMessage
	Revision uint64
	// TombstoneHorizon: every tombstone with updatedAt at or before it has been
	// purged. Zero when none ever was.
	TombstoneHorizon time.Time
}

func Open(path string) (*Store, error) {
	return OpenWithOptions(path, Options{})
}

func OpenWithOptions(path string, options Options) (*Store, error) {
	if strings.TrimSpace(path) == "" {
		return nil, errors.New("data file path is required")
	}
	if options.TombstoneRetention < 0 {
		return nil, errors.New("tombstone retention must not be negative")
	}
	now := options.Now
	if now == nil {
		now = time.Now
	}
	s := &Store{
		path:      filepath.Clean(path),
		tasks:     make(map[string]Task),
		retention: options.TombstoneRetention,
		now:       now,
		changed:   make(chan struct{}),
	}
	if err := ensureWritableDirectory(filepath.Dir(s.path)); err != nil {
		return nil, err
	}
	s.markReadiness(nil)
	existed, digest, state, err := s.load()
	if err != nil {
		return nil, err
	}
	// A revision only moves forward within one store ID; a new ID starts from
	// whatever revision the file carries, so a restored backup reports its own
	// (lower) revision and older clients, which only compare revisions, notice.
	s.revision = state.Revision
	if existed && headMatches(s.path, digest, state.StoreID, state.Revision) {
		s.storeID = state.StoreID
		if err := s.purgeAtOpen(); err != nil {
			return nil, err
		}
		return s, nil
	}
	storeID, err := newStoreID()
	if err != nil {
		return nil, err
	}
	s.storeID = storeID
	if _, err := writeStateAtomic(s.path, s.tasks, s.pomodoro, s.rss, s.revision, s.storeID, s.horizon); err != nil {
		return nil, fmt.Errorf("persist store id: %w", err)
	}
	switch {
	case !existed:
		log.Printf("sync store created id=%s", storeID)
	case state.StoreID == "":
		log.Printf("sync store assigned id=%s revision=%d", storeID, s.revision)
	default:
		log.Printf("sync store data file does not match its head (restored or edited); store id rotated %s -> %s revision=%d; clients will upload their data again", state.StoreID, storeID, s.revision)
	}
	if err := s.purgeAtOpen(); err != nil {
		return nil, err
	}
	return s, nil
}

// purgeAtOpen drops tombstones that aged out while the server was stopped.
func (s *Store) purgeAtOpen() error {
	next := cloneTasks(s.tasks)
	horizon, purged := s.purgeTombstones(next, s.horizon)
	if purged == 0 {
		return nil
	}
	if _, err := writeStateAtomic(s.path, next, s.pomodoro, s.rss, s.revision+1, s.storeID, horizon); err != nil {
		return fmt.Errorf("persist tombstone purge: %w", err)
	}
	s.tasks = next
	s.horizon = horizon
	s.revision++
	log.Printf("sync store purged %d tombstones horizon=%s", purged, horizon.Format(time.RFC3339Nano))
	return nil
}

// purgeTombstones removes, in place, tombstones last changed before the
// retention window and returns the raised horizon and how many it removed.
//
// The horizon stands in for every purged tombstone: an id the server does not
// hold whose updatedAt is at or before it is treated as deleted (see accept).
// Exact last-write-wins would need each purged tombstone's own time; using the
// horizon instead only differs for an edit that is older than the retention
// window, was never uploaded, and targets a task deleted even earlier: that
// edit loses to the delete.
func (s *Store) purgeTombstones(tasks map[string]Task, horizon time.Time) (time.Time, int) {
	if s.retention <= 0 {
		return horizon, 0
	}
	cutoff := s.now().UTC().Add(-s.retention)
	purged := 0
	for id, task := range tasks {
		if task.DeletedAt == nil || !task.UpdatedAt.Before(cutoff) {
			continue
		}
		delete(tasks, id)
		purged++
		if task.UpdatedAt.After(horizon) {
			horizon = task.UpdatedAt
		}
	}
	return horizon, purged
}

// accept reports whether an incoming task the server does not hold may be
// stored. One at or before the horizon is a copy of a task whose tombstone was
// purged (a device that missed the delete), or a tombstone the server no longer
// needs; storing it would bring the task back.
func accept(task Task, horizon time.Time) bool {
	return horizon.IsZero() || task.UpdatedAt.After(horizon)
}

// TombstoneHorizon reports the current purge horizon (zero if nothing was
// ever purged).
func (s *Store) TombstoneHorizon() time.Time {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.horizon
}

// StoreID names this data file's history; it never changes while running.
func (s *Store) StoreID() string {
	return s.storeID
}

func ensureWritableDirectory(directory string) error {
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return fmt.Errorf("create data directory: %w", err)
	}
	probe, err := os.CreateTemp(directory, ".write-probe-*")
	if err != nil {
		return fmt.Errorf("data directory is not writable: %w", err)
	}
	probePath := probe.Name()
	if _, err := probe.Write([]byte{0}); err != nil {
		probe.Close()
		os.Remove(probePath)
		return fmt.Errorf("write data directory probe: %w", err)
	}
	if err := probe.Sync(); err != nil {
		probe.Close()
		os.Remove(probePath)
		return fmt.Errorf("sync data directory probe: %w", err)
	}
	if err := probe.Close(); err != nil {
		os.Remove(probePath)
		return fmt.Errorf("close data directory probe: %w", err)
	}
	if err := os.Remove(probePath); err != nil {
		return fmt.Errorf("remove data directory probe: %w", err)
	}
	return nil
}

// Ready verifies that the persistence directory is still writable. It is used
// by the health endpoint so a full or detached data volume is not reported as
// healthy merely because the HTTP listener is alive.
func (s *Store) Ready() error {
	s.mu.Lock()
	if s.needsDirectorySync {
		err := syncDirectory(filepath.Dir(s.path))
		if err == nil {
			s.needsDirectorySync = false
		}
		s.markReadiness(err)
		s.mu.Unlock()
		return err
	}
	s.mu.Unlock()

	s.readinessMu.Lock()
	defer s.readinessMu.Unlock()
	if !s.readinessCheckedAt.IsZero() {
		elapsed := time.Since(s.readinessCheckedAt)
		if elapsed >= 0 && elapsed < readinessCacheTTL {
			return s.readinessErr
		}
	}
	s.readinessErr = ensureWritableDirectory(filepath.Dir(s.path))
	s.readinessCheckedAt = time.Now()
	return s.readinessErr
}

func (s *Store) markReadiness(err error) {
	s.readinessMu.Lock()
	s.readinessErr = err
	s.readinessCheckedAt = time.Now()
	s.readinessMu.Unlock()
}

// load reads the data file into the store and returns the file's SHA-256 and
// header fields (the document bodies are dropped so a large file is not kept
// in memory twice); existed is false when there is no data file yet.
func (s *Store) load() (existed bool, digest string, header diskState, err error) {
	file, err := os.Open(s.path)
	if errors.Is(err, os.ErrNotExist) {
		return false, "", diskState{}, nil
	}
	if err != nil {
		return false, "", diskState{}, fmt.Errorf("open data file: %w", err)
	}
	defer file.Close()
	const limit = maxDiskFileSize + diskReadHeadroom
	payload, err := io.ReadAll(io.LimitReader(file, limit+1))
	if err != nil {
		return false, "", diskState{}, fmt.Errorf("read data file: %w", err)
	}
	if len(payload) > limit {
		return false, "", diskState{}, fmt.Errorf("data file exceeds %d bytes", limit)
	}
	digest = payloadDigest(payload)
	var state diskState
	if err := s.decode(payload, &state); err != nil {
		return false, "", diskState{}, err
	}
	return true, digest, diskState{Version: state.Version, StoreID: state.StoreID, Revision: state.Revision}, nil
}

func (s *Store) decode(payload []byte, state *diskState) error {
	decoder := json.NewDecoder(bytes.NewReader(payload))
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(state); err != nil {
		return fmt.Errorf("decode data file: %w", err)
	}
	if err := requireEOF(decoder); err != nil {
		return fmt.Errorf("decode data file: %w", err)
	}
	if state.Version < oldestDiskVersion || state.Version > diskFormatVersion {
		return fmt.Errorf("unsupported data format version %d", state.Version)
	}
	if state.TombstoneHorizon != "" {
		horizon, err := time.Parse(time.RFC3339Nano, state.TombstoneHorizon)
		if err != nil {
			return fmt.Errorf("invalid tombstone horizon: %w", err)
		}
		s.horizon = horizon.UTC()
	}

	for index, raw := range state.Tasks {
		task, err := ParseTask(raw)
		if err != nil {
			return fmt.Errorf("invalid stored task %d: %w", index, err)
		}
		current, exists := s.tasks[task.ID]
		if !exists || shouldReplace(current, task) {
			s.tasks[task.ID] = task
		}
	}
	if len(bytes.TrimSpace(state.Pomodoro)) > 0 {
		pomodoro, err := ParsePomodoro(state.Pomodoro)
		if err != nil {
			return fmt.Errorf("invalid stored pomodoro: %w", err)
		}
		s.pomodoro = &pomodoro
	}
	if len(bytes.TrimSpace(state.RSS)) > 0 {
		rss, err := ParseRSS(state.RSS)
		if err != nil {
			return fmt.Errorf("invalid stored rss: %w", err)
		}
		s.rss = &rss
	}
	if err := validateCapacity(s.tasks); err != nil {
		return err
	}
	return nil
}

// Merge applies last-write-wins by updatedAt. Equal timestamps retain the
// server copy except that a tombstone wins over a live task. Deleted tasks are
// deliberately kept in the returned and persisted collection.
func (s *Store) Merge(incoming []Task) ([]json.RawMessage, error) {
	tasks, _, _, _, err := s.MergeAll(incoming, nil, nil)
	return tasks, err
}

// MergeAll atomically merges all user data represented by the sync protocol.
func (s *Store) MergeAll(incoming []Task, incomingPomodoro *Pomodoro, incomingRSS *RSS) ([]json.RawMessage, json.RawMessage, json.RawMessage, uint64, error) {
	result, err := s.Sync(incoming, incomingPomodoro, incomingRSS)
	return result.Tasks, result.Pomodoro, result.RSS, result.Revision, err
}

// Sync atomically merges all user data represented by the sync protocol and
// purges tombstones that left the retention window.
func (s *Store) Sync(incoming []Task, incomingPomodoro *Pomodoro, incomingRSS *RSS) (MergeResult, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.needsDirectorySync {
		if err := syncDirectory(filepath.Dir(s.path)); err != nil {
			s.markReadiness(err)
			return MergeResult{Revision: s.revision}, fmt.Errorf("sync data directory: %w", err)
		}
		s.needsDirectorySync = false
		s.markReadiness(nil)
	}

	next := cloneTasks(s.tasks)
	nextPomodoro := s.pomodoro
	nextRSS := s.rss
	changed := false
	for _, task := range incoming {
		current, exists := next[task.ID]
		if !exists && !accept(task, s.horizon) {
			continue
		}
		if !exists || shouldReplace(current, task) {
			next[task.ID] = task
			changed = true
		}
	}
	nextHorizon, purged := s.purgeTombstones(next, s.horizon)
	if purged > 0 {
		changed = true
		log.Printf("sync store purged %d tombstones horizon=%s", purged, nextHorizon.Format(time.RFC3339Nano))
	}
	if incomingPomodoro != nil {
		if nextPomodoro == nil {
			copy := *incomingPomodoro
			nextPomodoro = &copy
			changed = true
		} else {
			// The timer state stays last-write-wins, but focus records are an
			// append-only set: a session finished on an offline device must
			// survive even when another device later wrote a newer timer state.
			winner, loser := *nextPomodoro, *incomingPomodoro
			if incomingPomodoro.UpdatedAt.After(nextPomodoro.UpdatedAt) {
				winner, loser = *incomingPomodoro, *nextPomodoro
			}
			merged := mergeFocusHistory(winner, loser)
			if !bytes.Equal(merged.JSON, nextPomodoro.JSON) {
				nextPomodoro = &merged
				changed = true
			}
		}
	}
	if incomingRSS != nil {
		if nextRSS == nil {
			copy := *incomingRSS
			nextRSS = &copy
			changed = true
		} else if merged, rssChanged := mergeRSS(*nextRSS, *incomingRSS); rssChanged {
			nextRSS = &merged
			changed = true
		}
	}

	if changed {
		if err := validateCapacity(next); err != nil {
			return MergeResult{Revision: s.revision}, err
		}
		nextRevision := s.revision + 1
		replaced, err := writeStateAtomic(s.path, next, nextPomodoro, nextRSS, nextRevision, s.storeID, nextHorizon)
		if replaced {
			s.tasks = next
			s.pomodoro = nextPomodoro
			s.rss = nextRSS
			s.horizon = nextHorizon
			s.bumpRevisionLocked()
		}
		if err != nil {
			s.needsDirectorySync = replaced
			s.markReadiness(err)
			return MergeResult{Revision: s.revision}, err
		}
		s.markReadiness(nil)
	}
	var pomodoroJSON json.RawMessage
	if nextPomodoro != nil {
		pomodoroJSON = append(json.RawMessage(nil), nextPomodoro.JSON...)
	}
	var rssJSON json.RawMessage
	if nextRSS != nil {
		rssJSON = append(json.RawMessage(nil), nextRSS.JSON...)
	}
	return MergeResult{
		Tasks:            snapshot(next),
		Pomodoro:         pomodoroJSON,
		RSS:              rssJSON,
		Revision:         s.revision,
		TombstoneHorizon: s.horizon,
	}, nil
}

// WaitForChange blocks without polling until the store revision advances or
// the request context is cancelled. Each waiter shares one small signal channel.
// A caller ahead of the store (restored from an older backup) still waits: an
// older client re-polls at once on an answer it does not use, so answering
// immediately would make it spin. The handler reports the lower revision
// when the wait ends, and current clients resynchronize then.
func (s *Store) WaitForChange(ctx context.Context, after uint64) uint64 {
	s.mu.Lock()
	if s.revision > after {
		revision := s.revision
		s.mu.Unlock()
		return revision
	}
	changed := s.changed
	s.mu.Unlock()

	select {
	case <-changed:
	case <-ctx.Done():
	}
	return s.Revision()
}

func (s *Store) Revision() uint64 {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.revision
}

func (s *Store) bumpRevisionLocked() {
	s.revision++
	close(s.changed)
	s.changed = make(chan struct{})
}

func shouldReplace(current, incoming Task) bool {
	if incoming.UpdatedAt.After(current.UpdatedAt) {
		return true
	}
	if !incoming.UpdatedAt.Equal(current.UpdatedAt) {
		return false
	}
	// A delete and an edit can share the same client clock tick. Giving the
	// tombstone priority prevents an equal-time live copy from resurrecting it.
	return current.DeletedAt == nil && incoming.DeletedAt != nil
}

type focusRecordMetadata struct {
	ID              string          `json:"id"`
	EndedAt         string          `json:"endedAt"`
	DurationSeconds json.RawMessage `json:"durationSeconds"`
}

type focusRecord struct {
	key     string
	endedAt time.Time
	raw     json.RawMessage
}

// mergeFocusHistory returns winner with any focus records that only loser
// knows about. Records are identified by id (older clients may have written an
// empty id, so endedAt plus duration is the fallback identity). The winner's
// JSON is returned byte-for-byte when nothing new survives, which keeps repeated
// syncs idempotent and avoids spurious revision bumps.
func mergeFocusHistory(winner, loser Pomodoro) Pomodoro {
	winnerRecords, winnerFields, ok := decodeFocusHistory(winner.JSON)
	if !ok {
		return winner
	}
	loserRecords, _, ok := decodeFocusHistory(loser.JSON)
	if !ok || len(loserRecords) == 0 {
		return winner
	}

	known := make(map[string]struct{}, len(winnerRecords))
	for _, record := range winnerRecords {
		known[record.key] = struct{}{}
	}
	added := make(map[string]struct{})
	combined := append([]focusRecord(nil), winnerRecords...)
	for _, record := range loserRecords {
		if _, exists := known[record.key]; exists {
			continue
		}
		known[record.key] = struct{}{}
		added[record.key] = struct{}{}
		combined = append(combined, record)
	}
	if len(added) == 0 {
		return winner
	}

	sort.SliceStable(combined, func(i, j int) bool {
		return combined[i].endedAt.After(combined[j].endedAt)
	})
	if len(combined) > maxFocusHistory {
		combined = combined[:maxFocusHistory]
	}
	survivors := 0
	for _, record := range combined {
		if _, ok := added[record.key]; ok {
			survivors++
		}
	}
	if survivors == 0 {
		return winner
	}

	history := make([]json.RawMessage, len(combined))
	for index, record := range combined {
		history[index] = record.raw
	}
	encodedHistory, err := json.Marshal(history)
	if err != nil {
		return winner
	}
	winnerFields["focusHistory"] = encodedHistory
	encoded, err := json.Marshal(winnerFields)
	if err != nil {
		return winner
	}
	return Pomodoro{UpdatedAt: winner.UpdatedAt, JSON: encoded}
}

// decodeFocusHistory reports ok=false when the document is not an object or
// its focusHistory is present but not an array; the caller then leaves the
// document untouched rather than guessing.
func decodeFocusHistory(raw json.RawMessage) ([]focusRecord, map[string]json.RawMessage, bool) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return nil, nil, false
	}
	value, exists := fields["focusHistory"]
	if !exists || string(bytes.TrimSpace(value)) == "null" {
		return nil, fields, true
	}
	var items []json.RawMessage
	if err := json.Unmarshal(value, &items); err != nil {
		return nil, nil, false
	}
	records := make([]focusRecord, 0, len(items))
	for _, item := range items {
		var metadata focusRecordMetadata
		if err := json.Unmarshal(item, &metadata); err != nil {
			continue
		}
		endedAt, _ := time.Parse(time.RFC3339Nano, metadata.EndedAt)
		key := "id:" + metadata.ID
		if strings.TrimSpace(metadata.ID) == "" {
			key = "at:" + endedAt.UTC().Format(time.RFC3339Nano) + "/" + string(metadata.DurationSeconds)
		}
		records = append(records, focusRecord{key: key, endedAt: endedAt, raw: item})
	}
	return records, fields, true
}

func validateCapacity(tasks map[string]Task) error {
	if len(tasks) > maxStoredTasks {
		return fmt.Errorf("%w: at most %d tasks are allowed", ErrCapacityExceeded, maxStoredTasks)
	}
	total := 0
	for _, task := range tasks {
		total += len(task.JSON)
		if total > maxStoredJSONSize {
			return fmt.Errorf("%w: task JSON exceeds %d bytes", ErrCapacityExceeded, maxStoredJSONSize)
		}
	}
	return nil
}

func cloneTasks(source map[string]Task) map[string]Task {
	result := make(map[string]Task, len(source))
	for id, task := range source {
		result[id] = task
	}
	return result
}

func snapshot(tasks map[string]Task) []json.RawMessage {
	shared := sortedTaskJSON(tasks)
	for index, raw := range shared {
		shared[index] = append(json.RawMessage(nil), raw...)
	}
	return shared
}

// sortedTaskJSON lists the stored documents by id without copying them; the
// caller must not modify them.
func sortedTaskJSON(tasks map[string]Task) []json.RawMessage {
	ids := make([]string, 0, len(tasks))
	for id := range tasks {
		ids = append(ids, id)
	}
	sort.Strings(ids)

	result := make([]json.RawMessage, 0, len(ids))
	for _, id := range ids {
		result = append(result, tasks[id].JSON)
	}
	return result
}

func writeStateAtomic(path string, tasks map[string]Task, pomodoro *Pomodoro, rss *RSS, revision uint64, storeID string, horizon time.Time) (bool, error) {
	var horizonText string
	if !horizon.IsZero() {
		horizonText = horizon.UTC().Format(time.RFC3339Nano)
	}
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, 0o700); err != nil {
		return false, fmt.Errorf("create data directory: %w", err)
	}

	var pomodoroJSON json.RawMessage
	if pomodoro != nil {
		pomodoroJSON = pomodoro.JSON
	}
	var rssJSON json.RawMessage
	if rss != nil {
		rssJSON = rss.JSON
	}
	payload, err := json.Marshal(diskState{
		Version:          diskFormatVersion,
		StoreID:          storeID,
		Revision:         revision,
		TombstoneHorizon: horizonText,
		Tasks:            sortedTaskJSON(tasks),
		Pomodoro:         pomodoroJSON,
		RSS:              rssJSON,
	})
	if err != nil {
		return false, fmt.Errorf("encode data file: %w", err)
	}
	payload = append(payload, '\n')
	if len(payload) > maxDiskFileSize+diskWriteHeadroom {
		return false, fmt.Errorf("%w: encoded data file exceeds %d bytes", ErrCapacityExceeded, maxDiskFileSize)
	}

	temporary, err := os.CreateTemp(directory, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return false, fmt.Errorf("create temporary data file: %w", err)
	}
	temporaryPath := temporary.Name()
	defer os.Remove(temporaryPath)

	if err := temporary.Chmod(0o600); err != nil {
		temporary.Close()
		return false, fmt.Errorf("secure temporary data file: %w", err)
	}
	if _, err := temporary.Write(payload); err != nil {
		temporary.Close()
		return false, fmt.Errorf("write temporary data file: %w", err)
	}
	if err := temporary.Sync(); err != nil {
		temporary.Close()
		return false, fmt.Errorf("sync temporary data file: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return false, fmt.Errorf("close temporary data file: %w", err)
	}
	if err := replaceFile(temporaryPath, path); err != nil {
		return false, fmt.Errorf("replace data file: %w", err)
	}
	if err := syncDirectory(directory); err != nil {
		return true, fmt.Errorf("sync data directory: %w", err)
	}
	// A head that fails to update only costs one store ID rotation (and one
	// full upload from each client) at the next start; the data is safe.
	if err := writeHead(path, payloadDigest(payload), storeID, revision); err != nil {
		log.Printf("update sync store head: %v", err)
	}
	return true, nil
}

func requireEOF(decoder *json.Decoder) error {
	var extra any
	err := decoder.Decode(&extra)
	if errors.Is(err, io.EOF) {
		return nil
	}
	if err == nil {
		return errors.New("multiple JSON values are not allowed")
	}
	return err
}
