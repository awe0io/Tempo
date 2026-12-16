package store

import (
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"sort"
	"time"
)

// maxPurgedTombstones bounds the purged-tombstone record (16 bytes each,
// about 1.1 MiB in store.json at the cap). At five deletions a day the cap is
// reached after roughly 27 years; past it the oldest records are dropped.
const maxPurgedTombstones = 50_000

// purgedSet remembers tombstones removed from the task list: a 64-bit hash of
// the task id mapped to the tombstone's updatedAt in Unix nanoseconds. It is
// what lets the server keep exact last-write-wins after a purge without
// keeping the full task documents: an upload for a purged id is compared with
// the remembered time, the same comparison the tombstone itself would give.
type purgedSet map[uint64]int64

func purgeKey(id string) uint64 {
	sum := sha256.Sum256([]byte(id))
	return binary.BigEndian.Uint64(sum[:8])
}

func (p purgedSet) clone() purgedSet {
	result := make(purgedSet, len(p)+16)
	for key, value := range p {
		result[key] = value
	}
	return result
}

// remember records a purged tombstone, keeping the later time if the id was
// purged before.
func (p purgedSet) remember(id string, updatedAt time.Time) {
	key := purgeKey(id)
	if value := updatedAt.UnixNano(); value > p[key] {
		p[key] = value
	}
}

// lookup reports the purged tombstone time for id.
func (p purgedSet) lookup(id string) (time.Time, bool) {
	value, ok := p[purgeKey(id)]
	if !ok {
		return time.Time{}, false
	}
	return time.Unix(0, value).UTC(), true
}

// trim drops the oldest records beyond the cap and returns how many.
func (p purgedSet) trim() int {
	excess := len(p) - maxPurgedTombstones
	if excess <= 0 {
		return 0
	}
	type record struct {
		key   uint64
		value int64
	}
	records := make([]record, 0, len(p))
	for key, value := range p {
		records = append(records, record{key, value})
	}
	sort.Slice(records, func(i, j int) bool {
		if records[i].value != records[j].value {
			return records[i].value < records[j].value
		}
		return records[i].key < records[j].key
	})
	for _, item := range records[:excess] {
		delete(p, item.key)
	}
	return excess
}

// encode packs the set as base64 of sorted 16-byte (hash, time) records.
func (p purgedSet) encode() string {
	if len(p) == 0 {
		return ""
	}
	keys := make([]uint64, 0, len(p))
	for key := range p {
		keys = append(keys, key)
	}
	sort.Slice(keys, func(i, j int) bool { return keys[i] < keys[j] })
	packed := make([]byte, 16*len(keys))
	for index, key := range keys {
		binary.BigEndian.PutUint64(packed[16*index:], key)
		binary.BigEndian.PutUint64(packed[16*index+8:], uint64(p[key]))
	}
	return base64.StdEncoding.EncodeToString(packed)
}

func decodePurged(text string) (purgedSet, error) {
	result := purgedSet{}
	if text == "" {
		return result, nil
	}
	packed, err := base64.StdEncoding.DecodeString(text)
	if err != nil || len(packed)%16 != 0 {
		return nil, errors.New("invalid purged tombstone record")
	}
	for offset := 0; offset < len(packed); offset += 16 {
		key := binary.BigEndian.Uint64(packed[offset:])
		result[key] = int64(binary.BigEndian.Uint64(packed[offset+8:]))
	}
	return result, nil
}
