package httpapi

import (
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/hex"
	"encoding/json"
	"log"
	"net/http"
	"sync"
	"time"
)

const pairingLifetime = 5 * time.Minute

// Only one invitation is live. Generating another code revokes its predecessor.
// Invitations are memory-only; a restart invalidates them without touching data.
type pairingState struct {
	mu      sync.Mutex
	hash    [sha256.Size]byte
	expires time.Time
	now     func() time.Time
}

func newPairingState() *pairingState {
	return &pairingState{now: time.Now}
}

func (s *Server) createPairing(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is allowed")
		return
	}
	// This endpoint is for the server CLI, never an app or reverse-proxied client.
	if !s.requireLocalAdmin(w, r) {
		return
	}
	var code [32]byte
	if _, err := rand.Read(code[:]); err != nil {
		writeError(w, http.StatusInternalServerError, "pairing_unavailable", "could not create pairing invitation")
		return
	}
	p := s.pairing
	p.mu.Lock()
	p.hash = sha256.Sum256(code[:])
	p.expires = p.now().UTC().Add(pairingLifetime)
	expires := p.expires
	p.mu.Unlock()
	log.Printf("pairing invitation created expires=%s", expires.Format(time.RFC3339))
	writeJSON(w, http.StatusCreated, map[string]string{
		"code": hex.EncodeToString(code[:]), "expiresAt": expires.Format(time.RFC3339),
	})
}

func (s *Server) redeemPairing(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeError(w, http.StatusMethodNotAllowed, "method_not_allowed", "only POST is allowed")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, 1024)
	defer r.Body.Close()
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	var input struct {
		Code string `json:"code"`
	}
	if err := decoder.Decode(&input); err != nil {
		s.writeDecodeError(w, err)
		return
	}
	if err := requireEOF(decoder); err != nil {
		s.writeDecodeError(w, err)
		return
	}
	code, err := hex.DecodeString(input.Code)
	if err != nil || len(code) != 32 {
		logPairingRedeem(r, "malformed")
		writeError(w, http.StatusUnauthorized, "invalid_pairing", "pairing code is invalid or expired")
		return
	}
	hash := sha256.Sum256(code)
	p := s.pairing
	p.mu.Lock()
	valid := p.now().Before(p.expires) && subtle.ConstantTimeCompare(hash[:], p.hash[:]) == 1
	if valid {
		p.expires = time.Time{}
		p.hash = [sha256.Size]byte{}
	}
	p.mu.Unlock()
	if !valid {
		logPairingRedeem(r, "rejected")
		writeError(w, http.StatusUnauthorized, "invalid_pairing", "pairing code is invalid or expired")
		return
	}
	// Each pairing issues the device its own credential, which can be
	// revoked alone. It is exchanged only after explicit confirmation, over
	// HTTPS; it never appears in the invitation, URL, QR code or logs. Its
	// name comes from the device's first sync.
	device, token, err := s.devices.Register("", "")
	if err != nil {
		log.Printf("register paired device: %v", err)
		writeError(w, http.StatusServiceUnavailable, "pairing_unavailable", "could not issue a device credential")
		return
	}
	logPairingRedeem(r, "accepted device="+device.ID)
	// Values stay strings: shipped clients decode this as [String: String].
	writeJSON(w, http.StatusOK, map[string]string{"token": token, "deviceId": device.ID})
}

// logPairingRedeem records who tried to redeem an invitation and the outcome,
// so a device that joined (or kept guessing) can be told apart later. It never
// logs the code or the token.
func logPairingRedeem(r *http.Request, result string) {
	source := r.RemoteAddr
	if forwarded := r.Header.Get("X-Forwarded-For"); forwarded != "" {
		source += " via " + forwarded
	}
	agent := r.UserAgent()
	if len(agent) > 120 {
		agent = agent[:120]
	}
	log.Printf("pairing redeem result=%s source=%q agent=%q", result, source, agent)
}
