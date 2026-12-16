package main

import (
	"testing"
	"time"
)

func TestTombstoneRetentionConfig(t *testing.T) {
	t.Setenv("SYNC_TOKEN", "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef")
	cases := []struct {
		raw  string
		want time.Duration
		ok   bool
	}{
		{"", 180 * 24 * time.Hour, true},
		{"0", 0, true},
		{"30", 30 * 24 * time.Hour, true},
		{"3650", 3650 * 24 * time.Hour, true},
		{"29", 0, false},
		{"3651", 0, false},
		{"-1", 0, false},
		{"abc", 0, false},
	}
	for _, c := range cases {
		t.Setenv("SYNC_TOMBSTONE_RETENTION_DAYS", c.raw)
		config, err := loadConfig()
		if (err == nil) != c.ok {
			t.Fatalf("%q: error = %v", c.raw, err)
		}
		if c.ok && config.tombstoneRetention != c.want {
			t.Fatalf("%q: retention = %s, want %s", c.raw, config.tombstoneRetention, c.want)
		}
	}
}
