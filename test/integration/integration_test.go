package integration

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/yetone/magpie/internal/middleware"
	"github.com/yetone/magpie/internal/plugin"
	"github.com/yetone/magpie/internal/testenv"
)

func TestMain(m *testing.M) {
	os.Exit(testenv.Run(m))
}

// This runs the actual shared Bun host and the actual pooled moejs chain.
// No provider, credentials or real gateway configuration is used.
func TestBunAndMoejs(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	options := map[string]any{"dailyNewSessions": 3}
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0o755); err != nil {
		t.Fatal(err)
	}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.WriteFile(plugin.ListPath(), list, 0o600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	body := []byte(`{"model":"claude-test","stream":true,"system":"环境信息","tools":[{"name":"shell","input_schema":{"type":"object"}}],"messages":[{"role":"user","content":"你好 👋"}]}`)
	request := func(session string, hook bool) int {
		input := body
		if hook {
			run := plugin.GatewayBegin(t.Context(), input, plugin.GatewayContext{Session: session, Agent: "claude", Protocol: "anthropic", Model: "claude-test", Stream: true, Path: "/v1/messages"})
			if run == nil {
				t.Error("Bun hook did not run")
				return 0
			}
			defer run.Close()
			input = run.Body
			if !strings.Contains(string(input), "__magpie_session_control_v1") {
				t.Error("Bun hook supplied no proof")
				return 0
			}
		}
		r := middleware.Begin(middleware.Info{Protocol: "anthropic", Model: "claude-test", Stream: true, Agent: "claude", Path: "/v1/messages"})
		if r == nil {
			t.Error("middleware did not load")
			return 0
		}
		defer r.End()
		out, reject := r.Request(input)
		if reject != nil {
			return reject.Status
		}
		var want, got any
		json.Unmarshal(body, &want)
		json.Unmarshal(out, &got)
		w, _ := json.Marshal(want)
		g, _ := json.Marshal(got)
		if string(w) != string(g) {
			t.Errorf("body changed or marker leaked: got %s", out)
			return 0
		}
		return 200
	}
	if got := request("first", true); got != 200 {
		t.Fatalf("first session: %d; middleware states: %+v", got, middleware.States())
	}
	if got := request("first", true); got != 200 {
		t.Fatalf("existing session: %d", got)
	}
	if got := request("", true); got != 400 {
		t.Fatalf("missing ID: %d", got)
	}
	if got := request("", false); got != 503 {
		t.Fatalf("unavailable hook: %d", got)
	}
	var wg sync.WaitGroup
	statuses := make(chan int, 12)
	for i := range 12 {
		wg.Go(func() { statuses <- request(string(rune('a'+i)), true) })
	}
	wg.Wait()
	close(statuses)
	allowed, denied := 0, 0
	for status := range statuses {
		switch status {
		case 200:
			allowed++
		case 429:
			denied++
		default:
			t.Errorf("unexpected status: %d", status)
		}
	}
	if allowed != 2 || denied != 10 {
		t.Fatalf("concurrent new sessions: allowed=%d denied=%d", allowed, denied)
	}
	if got := request("first", true); got != 200 {
		t.Fatalf("old session at capacity: %d", got)
	}
	// A realistic large prompt must not turn the portable verifier into a
	// timeout (the middleware host keeps the original body on timeout).
	body, _ = json.Marshal(map[string]any{
		"model": "claude-test", "stream": true,
		"messages": []map[string]string{{"role": "user", "content": strings.Repeat("环境信息 abc ", 40000)}},
		"tools":    []map[string]any{{"name": "shell", "input_schema": map[string]string{"type": "object"}}},
	})
	if got := request("first", true); got != 200 {
		t.Fatalf("large existing session (%d bytes): %d", len(body), got)
	}
	t.Logf("large request: %d bytes, marker removed and input preserved", len(body))
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failed open: %+v", state)
		}
		t.Logf("middleware calls=%d failures=%d average=%.0fµs", state.Calls, state.Failures, state.AvgMicro)
	}
	options["rejectMissingSession"] = false
	options["dailyNewSessions"] = 0
	options["signingKey"] = "" // Existing GUI configurations may retain this field.
	if err := plugin.SetOptions(source, options); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	if got := request("", true); got != 200 {
		t.Fatalf("missing ID allowed with zero quota: %d", got)
	}
	if got := request("new", true); got != 429 {
		t.Fatalf("new ID with zero quota: %d", got)
	}
	options["signingKey"] = strings.Repeat("5b", 32)
	options["dailyNewSessions"] = 1
	if err := plugin.SetOptions(source, options); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	if got := request("custom-key", true); got != 200 {
		t.Fatalf("custom signingKey backwards compatibility: %d", got)
	}
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failed after option changes: %+v", state)
		}
	}
}
