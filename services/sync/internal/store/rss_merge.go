package store

import (
	"bytes"
	"encoding/json"
	"sort"
	"time"
)

// maxRSSArticleStates bounds the synced read/star states. Starred articles are
// always kept; beyond that the most recently changed states survive.
const maxRSSArticleStates = 5_000

var rssMergedLists = []string{"subscriptions", "folders", "articleStates"}

type rssItemMetadata struct {
	ID        string  `json:"id"`
	UpdatedAt *string `json:"updatedAt"`
	CreatedAt *string `json:"createdAt"`
	DeletedAt *string `json:"deletedAt"`
	StarredAt *string `json:"starredAt"`
}

type rssItem struct {
	id        string
	updatedAt time.Time
	deleted   bool
	starred   bool
	raw       json.RawMessage
}

// mergeRSS merges incoming into current. Each list item is identified by id
// and the newer updatedAt wins; on a tie the stored copy stays unless the
// incoming one is a deletion tombstone (deletedAt), mirroring task merging.
// Items only one side knows are kept. The document updatedAt becomes the later
// of the two. changed is false, and current is returned untouched, when the
// merge adds nothing, which keeps repeated syncs idempotent.
//
// A document that is not an object of arrays falls back to whole-document
// last-write-wins rather than guessing.
func mergeRSS(current, incoming RSS) (RSS, bool) {
	currentFields, currentLists, ok := decodeRSS(current.JSON)
	if !ok {
		return rssLastWriteWins(current, incoming)
	}
	incomingFields, incomingLists, ok := decodeRSS(incoming.JSON)
	if !ok {
		return rssLastWriteWins(current, incoming)
	}

	changed := incoming.UpdatedAt.After(current.UpdatedAt)
	fields := currentFields
	updatedAt := current.UpdatedAt
	if changed {
		fields = incomingFields
		updatedAt = incoming.UpdatedAt
	}

	for _, name := range rssMergedLists {
		merged, listChanged := mergeRSSList(currentLists[name], incomingLists[name])
		if name == "articleStates" {
			var trimmed bool
			merged, trimmed = trimRSSArticleStates(merged)
			listChanged = listChanged || trimmed
		}
		changed = changed || listChanged
		raws := make([]json.RawMessage, len(merged))
		for index, item := range merged {
			raws[index] = item.raw
		}
		encoded, err := json.Marshal(raws)
		if err != nil {
			return rssLastWriteWins(current, incoming)
		}
		fields[name] = encoded
	}
	if !changed {
		return current, false
	}
	encodedTime, _ := json.Marshal(updatedAt.UTC().Format(time.RFC3339Nano))
	fields["updatedAt"] = encodedTime
	encoded, err := json.Marshal(fields)
	if err != nil {
		return rssLastWriteWins(current, incoming)
	}
	return RSS{UpdatedAt: updatedAt, JSON: encoded}, true
}

func rssLastWriteWins(current, incoming RSS) (RSS, bool) {
	if incoming.UpdatedAt.After(current.UpdatedAt) {
		return incoming, true
	}
	return current, false
}

func mergeRSSList(current, incoming []rssItem) ([]rssItem, bool) {
	merged := append([]rssItem(nil), current...)
	index := make(map[string]int, len(merged))
	for position, item := range merged {
		index[item.id] = position
	}
	changed := false
	for _, item := range incoming {
		position, exists := index[item.id]
		if !exists {
			index[item.id] = len(merged)
			merged = append(merged, item)
			changed = true
			continue
		}
		existing := merged[position]
		replace := item.updatedAt.After(existing.updatedAt) ||
			(item.updatedAt.Equal(existing.updatedAt) && item.deleted && !existing.deleted)
		if replace && !bytes.Equal(existing.raw, item.raw) {
			merged[position] = item
			changed = true
		}
	}
	return merged, changed
}

func trimRSSArticleStates(items []rssItem) ([]rssItem, bool) {
	if len(items) <= maxRSSArticleStates {
		return items, false
	}
	sorted := append([]rssItem(nil), items...)
	sort.SliceStable(sorted, func(i, j int) bool {
		if sorted[i].starred != sorted[j].starred {
			return sorted[i].starred
		}
		return sorted[i].updatedAt.After(sorted[j].updatedAt)
	})
	return sorted[:maxRSSArticleStates], true
}

// decodeRSS returns the document's top-level fields and its merged lists.
// ok is false when the document or one of the lists has an unexpected shape.
func decodeRSS(raw json.RawMessage) (map[string]json.RawMessage, map[string][]rssItem, bool) {
	var fields map[string]json.RawMessage
	if err := json.Unmarshal(raw, &fields); err != nil || fields == nil {
		return nil, nil, false
	}
	lists := make(map[string][]rssItem, len(rssMergedLists))
	for _, name := range rssMergedLists {
		value, exists := fields[name]
		if !exists || string(bytes.TrimSpace(value)) == "null" {
			continue
		}
		var raws []json.RawMessage
		if err := json.Unmarshal(value, &raws); err != nil {
			return nil, nil, false
		}
		items := make([]rssItem, 0, len(raws))
		for _, itemRaw := range raws {
			var metadata rssItemMetadata
			if err := json.Unmarshal(itemRaw, &metadata); err != nil || metadata.ID == "" {
				continue
			}
			items = append(items, rssItem{
				id:        metadata.ID,
				updatedAt: rssItemTime(metadata),
				deleted:   metadata.DeletedAt != nil,
				starred:   metadata.StarredAt != nil,
				raw:       itemRaw,
			})
		}
		lists[name] = items
	}
	return fields, lists, true
}

// rssItemTime is the item's updatedAt, or createdAt for subscriptions written
// before they carried updatedAt.
func rssItemTime(metadata rssItemMetadata) time.Time {
	for _, value := range []*string{metadata.UpdatedAt, metadata.CreatedAt} {
		if value == nil {
			continue
		}
		if parsed, err := time.Parse(time.RFC3339Nano, *value); err == nil {
			return parsed.UTC()
		}
	}
	return time.Time{}
}
