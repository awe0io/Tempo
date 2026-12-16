package store

import (
	"bytes"
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// The store ID names one continuous history of the data file. Clients remember
// it next to the revision; when it changes they treat the server as having lost
// data and upload everything again. A revision alone cannot show that: after a
// restore the server keeps counting from the backup's revision and soon passes
// what clients remember.
//
// The ID is kept in store.json, so restoring a backup would bring the old ID
// back with it. The head file pins the exact bytes the running server last
// wrote. At startup, a data file that does not match it — replaced by a restore,
// edited by hand, or the head is missing — gets a new ID. The documented
// backup copies only store.json, so a restore always leaves a stale head
// behind. A restore that also brings back an old head (a whole-volume snapshot)
// must run `tempo-sync rotate-store-id`, which drops the head before the next
// start.

type storeHead struct {
	StoreID  string `json:"storeId"`
	Revision uint64 `json:"revision"`
	SHA256   string `json:"sha256"`
}

// HeadPath is the head file kept next to a data file.
func HeadPath(dataPath string) string {
	clean := filepath.Clean(dataPath)
	return filepath.Join(filepath.Dir(clean), "."+filepath.Base(clean)+".head")
}

func newStoreID() (string, error) {
	var raw [16]byte
	if _, err := rand.Read(raw[:]); err != nil {
		return "", fmt.Errorf("generate store id: %w", err)
	}
	return hex.EncodeToString(raw[:]), nil
}

func payloadDigest(payload []byte) string {
	sum := sha256.Sum256(payload)
	return hex.EncodeToString(sum[:])
}

// headMatches reports whether the head file vouches for exactly these bytes.
func headMatches(dataPath string, payload []byte, storeID string, revision uint64) bool {
	raw, err := os.ReadFile(HeadPath(dataPath))
	if err != nil || len(raw) > 4096 {
		return false
	}
	var head storeHead
	if err := json.Unmarshal(bytes.TrimSpace(raw), &head); err != nil {
		return false
	}
	return storeID != "" &&
		head.StoreID == storeID &&
		head.Revision == revision &&
		head.SHA256 == payloadDigest(payload)
}

func writeHead(dataPath string, payload []byte, storeID string, revision uint64) error {
	encoded, err := json.Marshal(storeHead{StoreID: storeID, Revision: revision, SHA256: payloadDigest(payload)})
	if err != nil {
		return err
	}
	return WriteFileAtomic(HeadPath(dataPath), append(encoded, '\n'))
}

// RotateIdentity gives an existing data file a new store ID. Run it with the
// service stopped, after restoring a backup that may have brought back its head
// file too. It returns the new ID.
func RotateIdentity(dataPath string) (string, error) {
	if _, err := os.Stat(dataPath); err != nil {
		return "", fmt.Errorf("data file: %w", err)
	}
	if err := os.Remove(HeadPath(dataPath)); err != nil && !errors.Is(err, os.ErrNotExist) {
		return "", fmt.Errorf("remove store head: %w", err)
	}
	reopened, err := Open(dataPath)
	if err != nil {
		return "", err
	}
	return reopened.StoreID(), nil
}

// WriteFileAtomic replaces path with payload through a synced temporary file,
// so a crash leaves either the old or the new content.
func WriteFileAtomic(path string, payload []byte) error {
	directory := filepath.Dir(path)
	temporary, err := os.CreateTemp(directory, "."+filepath.Base(path)+".tmp-*")
	if err != nil {
		return fmt.Errorf("create temporary file: %w", err)
	}
	temporaryPath := temporary.Name()
	defer os.Remove(temporaryPath)
	if err := temporary.Chmod(0o600); err != nil {
		temporary.Close()
		return fmt.Errorf("secure temporary file: %w", err)
	}
	if _, err := temporary.Write(payload); err != nil {
		temporary.Close()
		return fmt.Errorf("write temporary file: %w", err)
	}
	if err := temporary.Sync(); err != nil {
		temporary.Close()
		return fmt.Errorf("sync temporary file: %w", err)
	}
	if err := temporary.Close(); err != nil {
		return fmt.Errorf("close temporary file: %w", err)
	}
	if err := replaceFile(temporaryPath, path); err != nil {
		return fmt.Errorf("replace file: %w", err)
	}
	return syncDirectory(directory)
}
