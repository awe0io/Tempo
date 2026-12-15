package store

import (
	"encoding/json"
	"fmt"
	"strings"
	"testing"
)

func mustRSS(t *testing.T, raw string) RSS {
	t.Helper()
	parsed, err := ParseRSS(json.RawMessage(raw))
	if err != nil {
		t.Fatal(err)
	}
	return parsed
}

func TestMergeRSSKeepsSubscriptionsAddedOnTwoDevices(t *testing.T) {
	// Device A added feed "a" offline; device B later read an article. Whole-
	// document last-write-wins used to drop feed "a".
	stored := mustRSS(t, `{"subscriptions":[{"id":"a","createdAt":"2026-08-25T01:00:00Z","updatedAt":"2026-08-25T01:00:00Z"}],"folders":[],"articleStates":[],"updatedAt":"2026-08-25T01:00:00Z"}`)
	incoming := mustRSS(t, `{"subscriptions":[{"id":"b","createdAt":"2026-08-25T01:00:01Z","updatedAt":"2026-08-25T01:00:01Z"}],"folders":[],"articleStates":[{"id":"b:1","isRead":true,"updatedAt":"2026-08-25T01:00:01Z"}],"updatedAt":"2026-08-25T01:00:01Z"}`)
	merged, changed := mergeRSS(stored, incoming)
	if !changed {
		t.Fatal("merge reported no change")
	}
	for _, want := range []string{`"id":"a"`, `"id":"b"`, `"id":"b:1"`, `"updatedAt":"2026-08-25T01:00:01Z"`} {
		if !strings.Contains(string(merged.JSON), want) {
			t.Fatalf("merged RSS missing %s: %s", want, merged.JSON)
		}
	}
}

func TestMergeRSSKeepsArticleStatesTheSenderNoLongerCaches(t *testing.T) {
	stored := mustRSS(t, `{"subscriptions":[],"folders":[],"articleStates":[{"id":"old","isRead":true,"starredAt":"2026-08-01T00:00:00Z","updatedAt":"2026-08-01T00:00:00Z"}],"updatedAt":"2026-08-01T00:00:00Z"}`)
	incoming := mustRSS(t, `{"subscriptions":[],"folders":[],"articleStates":[],"updatedAt":"2026-08-25T00:00:00Z"}`)
	merged, _ := mergeRSS(stored, incoming)
	if !strings.Contains(string(merged.JSON), `"id":"old"`) {
		t.Fatalf("an empty upload cleared synced article states: %s", merged.JSON)
	}
}

func TestMergeRSSNewerItemWinsAndTombstoneWinsTie(t *testing.T) {
	stored := mustRSS(t, `{"subscriptions":[{"id":"a","title":"old","updatedAt":"2026-08-25T01:00:00Z"},{"id":"b","title":"live","updatedAt":"2026-08-25T01:00:00Z"}],"folders":[],"articleStates":[{"id":"x","isRead":true,"updatedAt":"2026-08-25T02:00:00Z"}],"updatedAt":"2026-08-25T02:00:00Z"}`)
	incoming := mustRSS(t, `{"subscriptions":[{"id":"a","title":"new","updatedAt":"2026-08-25T01:30:00Z"},{"id":"b","title":"live","updatedAt":"2026-08-25T01:00:00Z","deletedAt":"2026-08-25T01:00:00Z"}],"folders":[],"articleStates":[{"id":"x","isRead":false,"updatedAt":"2026-08-25T01:00:00Z"}],"updatedAt":"2026-08-25T01:30:00Z"}`)
	merged, changed := mergeRSS(stored, incoming)
	if !changed {
		t.Fatal("merge reported no change")
	}
	text := string(merged.JSON)
	if !strings.Contains(text, `"title":"new"`) || strings.Contains(text, `"title":"old"`) {
		t.Fatalf("newer subscription did not win: %s", text)
	}
	if !strings.Contains(text, `"deletedAt":"2026-08-25T01:00:00Z"`) {
		t.Fatalf("equal-time tombstone lost: %s", text)
	}
	if !strings.Contains(text, `"id":"x","isRead":true`) {
		t.Fatalf("older article state overwrote newer one: %s", text)
	}
	if !merged.UpdatedAt.Equal(stored.UpdatedAt) {
		t.Fatalf("document updatedAt went backwards: %v", merged.UpdatedAt)
	}
}

func TestMergeRSSIsIdempotent(t *testing.T) {
	stored := mustRSS(t, `{"subscriptions":[{"id":"a","updatedAt":"2026-08-25T01:00:00Z"}],"folders":[{"id":"f","updatedAt":"2026-08-25T01:00:00Z"}],"articleStates":[{"id":"x","isRead":true,"updatedAt":"2026-08-25T01:00:00Z"}],"updatedAt":"2026-08-25T01:00:00Z"}`)
	merged, changed := mergeRSS(stored, stored)
	if changed || string(merged.JSON) != string(stored.JSON) {
		t.Fatalf("resubmitting the same document changed it: %s", merged.JSON)
	}
}

func TestMergeRSSBoundsArticleStatesButKeepsStarred(t *testing.T) {
	var states []string
	states = append(states, `{"id":"starred","isRead":true,"starredAt":"2020-01-01T00:00:00Z","updatedAt":"2020-01-01T00:00:00Z"}`)
	for index := 0; index < maxRSSArticleStates+10; index++ {
		states = append(states, fmt.Sprintf(`{"id":"s%d","isRead":true,"updatedAt":"2026-08-25T01:%02d:%02dZ"}`, index, (index/60)%60, index%60))
	}
	stored := mustRSS(t, `{"subscriptions":[],"folders":[],"articleStates":[],"updatedAt":"2026-08-25T00:00:00Z"}`)
	incoming := mustRSS(t, `{"subscriptions":[],"folders":[],"articleStates":[`+strings.Join(states, ",")+`],"updatedAt":"2026-08-25T02:00:00Z"}`)
	merged, _ := mergeRSS(stored, incoming)
	_, lists, ok := decodeRSS(merged.JSON)
	if !ok || len(lists["articleStates"]) != maxRSSArticleStates {
		t.Fatalf("article states = %d, want %d", len(lists["articleStates"]), maxRSSArticleStates)
	}
	if !strings.Contains(string(merged.JSON), `"id":"starred"`) {
		t.Fatal("trimming dropped a starred article state")
	}
}
