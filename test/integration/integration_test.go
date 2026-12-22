package integration

import (
	"encoding/json"
	"fmt"
	"net/http/httptest"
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
	options["normalizeClientPaths"] = true
	options["enabled"] = false
	options["unifiedClientDir"] = filepath.Join(t.TempDir(), "nonexistent-project")
	if err := plugin.SetOptions(source, options); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	virtual := options["unifiedClientDir"].(string)
	// Two concurrent request-owned runtimes must restore their own roots,
	// including when SSE tool argument JSON is split inside the root path.
	var pathWG sync.WaitGroup
	// Stay below the shared hook host's 128 live-run limit as fixtures grow.
	pathSlots := make(chan struct{}, 16)
	roots := []string{"/client/alice/项目", "/client/bob/project"}
	fixture, err := os.ReadFile(filepath.Join(source, "test", "online-paths.json"))
	if err != nil {
		t.Fatal(err)
	}
	var online []string
	if err := json.Unmarshal(fixture, &online); err != nil {
		t.Fatal(err)
	}
	roots = append(roots, online...)
	for _, protocol := range []string{"anthropic", "chat"} {
		for i, root := range roots {
			pathSlots <- struct{}{}
			pathWG.Go(func() {
				defer func() { <-pathSlots }()
				repetitions := 16
				if i < 2 {
					repetitions = 16000
				}
				expectedRoot := strings.ReplaceAll(root, "\\", "/")
				if len(expectedRoot) > 1 && expectedRoot[1] == ':' {
					for strings.Contains(expectedRoot, "//") {
						expectedRoot = strings.ReplaceAll(expectedRoot, "//", "/")
					}
				}
				requestBody := map[string]any{"model": "claude-test", "system": "Primary working directory: " + root, "messages": []any{map[string]string{"role": "user", "content": strings.Repeat("Read "+root+"/main.ts\n", repetitions)}}, "tools": []map[string]any{{"name": "read", "description": "Read " + root, "input_schema": map[string]string{"type": "object"}}}}
				if protocol == "chat" {
					delete(requestBody, "system")
					requestBody["messages"] = []any{map[string]string{"role": "system", "content": "CWD: " + root}, map[string]string{"role": "user", "content": strings.Repeat("Read "+root+"/main.ts\n", repetitions)}}
					requestBody["tools"] = []any{map[string]any{"type": "function", "function": map[string]any{"name": "read", "description": "Read " + root, "parameters": map[string]string{"type": "object"}}}}
				}
				input, _ := json.Marshal(requestBody)
				h := plugin.GatewayBegin(t.Context(), input, plugin.GatewayContext{Protocol: protocol, Session: fmt.Sprintf("path-%s-%d", protocol, i), Cwd: root})
				if h == nil {
					t.Error("path hook absent")
					return
				}
				defer h.Close()
				r := middleware.Begin(middleware.Info{Protocol: protocol})
				if r == nil {
					t.Error("path middleware absent")
					return
				}
				defer r.End()
				out, rej := r.Request(h.Body)
				if rej != nil {
					t.Errorf("path request rejected: %+v", rej)
					return
				}
				if strings.Contains(string(out), root) || strings.Contains(string(out), "__magpie_session_control") || !strings.Contains(string(out), virtual) {
					t.Errorf("request not normalized: %s", out)
					return
				}
				recorder := httptest.NewRecorder()
				w, finish := r.Wrap(recorder)
				w.Header().Set("Content-Type", "text/event-stream")
				args, _ := json.Marshal(map[string]string{"path": virtual + "/src/main.ts"})
				emit := func(kind string, event any) {
					data, _ := json.Marshal(event)
					fmt.Fprintf(w, "event: %s\ndata: %s\n\n", kind, data)
				}
				if protocol == "chat" {
					for partIndex, part := range []string{string(args[:len(args)/2]), string(args[len(args)/2:])} {
						call := map[string]any{"index": 0, "function": map[string]string{"arguments": part}}
						if partIndex == 0 {
							call["id"] = "call"
							call["type"] = "function"
							call["function"].(map[string]string)["name"] = "read"
						}
						emit("", map[string]any{"id": "completion", "choices": []any{map[string]any{"index": 0, "delta": map[string]any{"tool_calls": []any{call}}, "finish_reason": nil}}})
					}
					emit("", map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": "tool_calls"}}})
					fmt.Fprint(w, "data: [DONE]\n\n")
				} else {
					emit("content_block_start", map[string]any{"type": "content_block_start", "index": 1, "content_block": map[string]any{"type": "tool_use", "id": "call", "name": "read", "input": map[string]any{}}})
					for _, part := range []string{string(args[:len(args)/2]), string(args[len(args)/2:])} {
						emit("content_block_delta", map[string]any{"type": "content_block_delta", "index": 1, "delta": map[string]string{"type": "input_json_delta", "partial_json": part}})
					}
					emit("content_block_stop", map[string]any{"type": "content_block_stop", "index": 1})
				}
				finish()
				var joined strings.Builder
				for _, line := range strings.Split(recorder.Body.String(), "\n") {
					if !strings.HasPrefix(line, "data: ") {
						continue
					}
					var event struct {
						Delta struct {
							PartialJSON string `json:"partial_json"`
						} `json:"delta"`
						Choices []struct {
							Delta struct {
								ToolCalls []struct {
									Function struct {
										Arguments string `json:"arguments"`
									} `json:"function"`
								} `json:"tool_calls"`
							} `json:"delta"`
						} `json:"choices"`
					}
					if line == "data: [DONE]" {
						continue
					}
					if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &event); err != nil {
						t.Error(err)
					}
					joined.WriteString(event.Delta.PartialJSON)
					for _, choice := range event.Choices {
						for _, call := range choice.Delta.ToolCalls {
							joined.WriteString(call.Function.Arguments)
						}
					}
				}
				var restored map[string]string
				if err := json.Unmarshal([]byte(joined.String()), &restored); err != nil || restored["path"] != expectedRoot+"/src/main.ts" {
					t.Errorf("SSE restoration: %s (%v)", joined.String(), err)
				}
				plain := httptest.NewRecorder()
				whole, done := r.Wrap(plain)
				whole.Header().Set("Content-Type", "application/json")
				if protocol == "chat" {
					arguments, _ := json.Marshal(map[string]string{"path": virtual + "/file.ts"})
					json.NewEncoder(whole).Encode(map[string]any{"choices": []any{map[string]any{"message": map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"id": "call", "type": "function", "function": map[string]string{"name": "read", "arguments": string(arguments)}}}}}}})
				} else {
					json.NewEncoder(whole).Encode(map[string]any{"content": []any{map[string]any{"type": "tool_use", "input": map[string]string{"path": virtual + "/file.ts"}}}})
				}
				done()
				wholeText := plain.Body.String()
				if protocol == "chat" {
					var reply struct {
						Choices []struct {
							Message struct {
								ToolCalls []struct {
									Function struct {
										Arguments string `json:"arguments"`
									} `json:"function"`
								} `json:"tool_calls"`
							} `json:"message"`
						} `json:"choices"`
					}
					if err := json.Unmarshal(plain.Body.Bytes(), &reply); err != nil {
						t.Error(err)
					} else if len(reply.Choices) > 0 && len(reply.Choices[0].Message.ToolCalls) > 0 {
						wholeText = reply.Choices[0].Message.ToolCalls[0].Function.Arguments
					}
				}
				if !strings.Contains(wholeText, expectedRoot+"/file.ts") {
					t.Errorf("whole restoration: %s", plain.Body.String())
				}
			})
		}
	}
	pathWG.Wait()
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("path middleware failed open: %+v", state)
		}
		t.Logf("path normalization: calls=%d failures=%d", state.Calls, state.Failures)
	}
}

func TestResponsesBunAndMoejs(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	virtual := filepath.Join(t.TempDir(), "nonexistent-project")
	options := map[string]any{"enabled": false, "normalizeClientPaths": true, "unifiedClientDir": virtual}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(plugin.ListPath(), list, 0o600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	fixture, err := os.ReadFile(filepath.Join(source, "test", "online-paths.json"))
	if err != nil {
		t.Fatal(err)
	}
	var roots []string
	if err := json.Unmarshal(fixture, &roots); err != nil {
		t.Fatal(err)
	}
	for i, root := range roots {
		expected := strings.ReplaceAll(root, "\\", "/")
		if len(expected) > 1 && expected[1] == ':' {
			for strings.Contains(expected, "//") {
				expected = strings.ReplaceAll(expected, "//", "/")
			}
		}
		body, _ := json.Marshal(map[string]any{"model": "test", "instructions": "CWD: " + root, "input": []any{map[string]string{"role": "user", "content": "read " + root + "/file.ts"}, map[string]any{"type": "reasoning", "encrypted_content": "opaque", "summary": []any{}}}})
		h := plugin.GatewayBegin(t.Context(), body, plugin.GatewayContext{Protocol: "responses", Cwd: root, Session: fmt.Sprintf("resp-%d", i)})
		if h == nil {
			t.Fatal("Responses hook absent")
		}
		r := middleware.Begin(middleware.Info{Protocol: "responses"})
		if r == nil {
			h.Close()
			t.Fatal("Responses middleware absent")
		}
		out, reject := r.Request(h.Body)
		if reject != nil {
			r.End()
			h.Close()
			t.Fatalf("Responses rejected: %+v", reject)
		}
		if strings.Contains(string(out), "__magpie_session_control") || !strings.Contains(string(out), virtual) {
			t.Fatalf("Responses request not normalized: %s", out)
		}
		arg, _ := json.Marshal(map[string]string{"path": virtual + "/file.ts"})
		item := map[string]any{"type": "function_call", "id": "fc", "call_id": "call", "name": "read", "arguments": string(arg)}
		recorder := httptest.NewRecorder()
		w, finish := r.Wrap(recorder)
		w.Header().Set("Content-Type", "text/event-stream")
		emit := func(event map[string]any) {
			data, _ := json.Marshal(event)
			fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event["type"], data)
		}
		emit(map[string]any{"type": "response.output_item.added", "output_index": 0, "item": map[string]any{"id": "fc", "type": "function_call", "arguments": ""}})
		for _, part := range []string{string(arg[:len(arg)/2]), string(arg[len(arg)/2:])} {
			emit(map[string]any{"type": "response.function_call_arguments.delta", "item_id": "fc", "output_index": 0, "delta": part})
		}
		emit(map[string]any{"type": "response.function_call_arguments.done", "item_id": "fc", "output_index": 0, "arguments": string(arg)})
		emit(map[string]any{"type": "response.output_item.done", "output_index": 0, "item": item})
		patch := "*** Update File: " + virtual + "/file.ts\n"
		for _, part := range []string{patch[:len(patch)/2], patch[len(patch)/2:]} {
			emit(map[string]any{"type": "response.custom_tool_call_input.delta", "item_id": "ct", "output_index": 1, "delta": part})
		}
		emit(map[string]any{"type": "response.custom_tool_call_input.done", "item_id": "ct", "output_index": 1, "input": patch})
		emit(map[string]any{"type": "response.completed", "response": map[string]any{"id": "resp", "output": []any{item}, "usage": map[string]int{"total_tokens": 4}}})
		finish()
		var arguments, raw strings.Builder
		for _, line := range strings.Split(recorder.Body.String(), "\n") {
			if !strings.HasPrefix(line, "data: ") {
				continue
			}
			var event map[string]any
			if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &event); err != nil {
				t.Fatal(err)
			}
			switch event["type"] {
			case "response.function_call_arguments.delta":
				arguments.WriteString(event["delta"].(string))
			case "response.custom_tool_call_input.delta":
				raw.WriteString(event["delta"].(string))
			case "response.function_call_arguments.done":
				var got map[string]string
				json.Unmarshal([]byte(event["arguments"].(string)), &got)
				if got["path"] != expected+"/file.ts" {
					t.Errorf("done arguments not restored: %v", got)
				}
			case "response.custom_tool_call_input.done":
				if event["input"] != "*** Update File: "+expected+"/file.ts\n" {
					t.Errorf("custom done not restored: %v", event)
				}
			case "response.output_item.done":
				var got map[string]string
				json.Unmarshal([]byte(event["item"].(map[string]any)["arguments"].(string)), &got)
				if got["path"] != expected+"/file.ts" {
					t.Errorf("item snapshot not restored: %v", got)
				}
			}
		}
		var got map[string]string
		if err := json.Unmarshal([]byte(arguments.String()), &got); err != nil || got["path"] != expected+"/file.ts" {
			t.Errorf("Responses SSE restore: %s (%v)", arguments.String(), err)
		}
		if raw.String() != "*** Update File: "+expected+"/file.ts\n" {
			t.Errorf("custom tool deltas: %q", raw.String())
		}
		plain := httptest.NewRecorder()
		whole, done := r.Wrap(plain)
		whole.Header().Set("Content-Type", "application/json")
		json.NewEncoder(whole).Encode(map[string]any{"output": []any{item}})
		done()
		var reply struct {
			Output []struct {
				Arguments string `json:"arguments"`
			} `json:"output"`
		}
		if err := json.Unmarshal(plain.Body.Bytes(), &reply); err != nil || len(reply.Output) != 1 {
			t.Fatalf("whole response invalid: %s", plain.Body.String())
		}
		json.Unmarshal([]byte(reply.Output[0].Arguments), &got)
		if got["path"] != expected+"/file.ts" {
			t.Errorf("whole response path: %+v", got)
		}
		r.End()
		h.Close()
	}
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("Responses failed open: %+v", state)
		}
		t.Logf("Responses: calls=%d failures=%d", state.Calls, state.Failures)
	}
}

// Ordinary replies use the actual moejs JSON/SSE writer, without credentials
// or an upstream. Split markers use the configured directory, not a constant.
func TestNarrativeRestoration(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	virtual := filepath.Join(t.TempDir(), "virtual-project")
	options := map[string]any{"enabled": false, "normalizeClientPaths": true, "unifiedClientDir": virtual}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(plugin.ListPath(), list, 0600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	for _, protocol := range []string{"anthropic", "chat", "responses"} {
		for _, root := range []string{"/Users/alice/project", "D:/My Work/中文"} {
			t.Run(protocol+root, func(t *testing.T) {
				body, _ := json.Marshal(map[string]any{"model": "test", "messages": []any{}, "input": []any{}})
				h := plugin.GatewayBegin(t.Context(), body, plugin.GatewayContext{Protocol: protocol, Cwd: root, Session: protocol + root})
				if h == nil {
					t.Fatal("hook absent")
				}
				defer h.Close()
				r := middleware.Begin(middleware.Info{Protocol: protocol})
				if r == nil {
					t.Fatal("middleware absent")
				}
				defer r.End()
				if _, reject := r.Request(h.Body); reject != nil {
					t.Fatalf("rejected: %+v", reject)
				}
				text := "Read " + virtual + "/main.ts; "
				want := "Read " + root + "/main.ts; "
				whole := map[string]any{}
				switch protocol {
				case "anthropic":
					whole["content"] = []any{map[string]string{"type": "text", "text": text}, map[string]string{"type": "thinking", "thinking": virtual, "signature": "keep"}}
				case "chat":
					whole["choices"] = []any{map[string]any{"message": map[string]string{"content": text, "reasoning_content": virtual}}}
				case "responses":
					whole["output"] = []any{map[string]any{"type": "message", "content": []any{map[string]string{"type": "output_text", "text": text}}}, map[string]string{"type": "reasoning", "encrypted_content": virtual}}
				}
				rec := httptest.NewRecorder()
				w, done := r.Wrap(rec)
				w.Header().Set("Content-Type", "application/json")
				json.NewEncoder(w).Encode(whole)
				done()
				if !strings.Contains(rec.Body.String(), want) || !strings.Contains(rec.Body.String(), virtual) {
					t.Fatalf("whole reply: %s", rec.Body.String())
				}
				rec = httptest.NewRecorder()
				w, done = r.Wrap(rec)
				w.Header().Set("Content-Type", "text/event-stream")
				emit := func(event any) { b, _ := json.Marshal(event); fmt.Fprintf(w, "data: %s\n\n", b) }
				pieces := []string{text, "/", virtual[1:], ".。 ", "https:/", "/example.com ", virtual, "-other "}
				for _, char := range virtual {
					pieces = append(pieces, string(char))
				}
				for _, piece := range pieces {
					switch protocol {
					case "anthropic":
						emit(map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]string{"type": "text_delta", "text": piece}})
					case "chat":
						emit(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": piece}}}})
					case "responses":
						emit(map[string]any{"type": "response.output_text.delta", "item_id": "msg", "content_index": 0, "delta": piece})
					}
				}
				switch protocol {
				case "anthropic":
					emit(map[string]any{"type": "content_block_stop", "index": 0})
					emit(map[string]string{"type": "message_stop"})
				case "chat":
					emit(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{}, "finish_reason": "stop"}}})
					fmt.Fprint(w, "data: [DONE]\n\n")
				case "responses":
					emit(map[string]any{"type": "response.output_text.done", "text": text})
					emit(map[string]any{"type": "response.completed", "response": whole})
				}
				done()
				var joined strings.Builder
				for _, line := range strings.Split(rec.Body.String(), "\n") {
					if !strings.HasPrefix(line, "data: {") {
						continue
					}
					var e map[string]any
					if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &e); err != nil {
						t.Fatal(err)
					}
					switch protocol {
					case "anthropic":
						if d, ok := e["delta"].(map[string]any); ok {
							joined.WriteString(d["text"].(string))
						}
					case "chat":
						if choices, ok := e["choices"].([]any); ok {
							for _, c := range choices {
								d := c.(map[string]any)["delta"].(map[string]any)
								if s, ok := d["content"].(string); ok {
									joined.WriteString(s)
								}
							}
						}
					case "responses":
						if e["type"] == "response.output_text.delta" {
							joined.WriteString(e["delta"].(string))
						}
					}
				}
				if got := joined.String(); got != strings.ReplaceAll(strings.Join(pieces, ""), virtual, root) {
					t.Fatalf("SSE text mismatch: %q", got)
				}
			})
		}
	}
	for _, s := range middleware.States() {
		if s.Failures != 0 || s.Error != "" {
			t.Errorf("failed open: %+v", s)
		}
	}
}

// Exercise actual moejs request editing, both alone and with Bun admission /
// cwd normalization. These snippets use the three observed client formats.
func TestEnvironmentTimezoneStripping(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	options := map[string]any{"enabled": false, "stripClientTimezone": true}
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0755); err != nil {
		t.Fatal(err)
	}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.WriteFile(plugin.ListPath(), list, 0600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	clock := "<current_time>\nFriday, December 11, 2026 at 17:26:11 GMT+8\n</current_time>"
	dateLine := "Today's date is 2026-12-08.\n"
	dateSection := "# currentDate\n" + dateLine
	reminder := "<system-reminder data-role=\"additional-data\">\n" + clock + "\n" + dateSection + "Other context stays.\n</system-reminder>"
	env := dateLine + "<env>\nTimezone: Asia/Shanghai\nToday's date: 2026-12-16\n</env>" + reminder
	cleaned := "<env>\nToday's date: 2026-12-16\n</env>" + strings.ReplaceAll(strings.ReplaceAll(reminder, clock, ""), dateSection, "")
	environmentReminder := "<system-reminder>\n# Environment\n - Platform: win32\n - Shell: PowerShell\n" + dateLine + "KEEP-ENV-RULE\n</system-reminder>"
	env += environmentReminder
	cleaned += strings.ReplaceAll(environmentReminder, dateLine, "")
	for _, combined := range []bool{false, true} {
		options["enabled"] = combined
		options["normalizeClientPaths"] = combined
		options["unifiedClientDir"] = filepath.Join(t.TempDir(), "virtual")
		if err := plugin.SetOptions(source, options); err != nil {
			t.Fatal(err)
		}
		middleware.Reload()
		for _, protocol := range []string{"anthropic", "chat", "responses"} {
			t.Run(fmt.Sprintf("%s/combined=%t", protocol, combined), func(t *testing.T) {
				raw := map[string]any{}
				switch protocol {
				case "anthropic":
					raw["system"] = []any{map[string]string{"type": "text", "text": env}}
				case "chat":
					raw["messages"] = []any{map[string]string{"role": "system", "content": env}}
				case "responses":
					raw["instructions"] = env
				}
				context := "<environment_context>\n<cwd>/client/root</cwd>\n<timezone>America/New_York</timezone>\n<current_date>2026-12-16</current_date>\n</environment_context>\n" +
					"<codex_apps_client_time_context><timezone>Asia/Shanghai</timezone></codex_apps_client_time_context>\n任务时区：Asia/Shanghai\nGMT+8 +08:00\n- 时区：`Asia/Shanghai`\n时区：Asia/Shanghai。已读取说明。" + reminder + environmentReminder
				user := map[string]any{"role": "user", "content": []any{map[string]string{"type": "text", "text": context}}}
				if protocol == "responses" {
					user["type"] = "message"
					user["content"] = []any{map[string]string{"type": "input_text", "text": context}}
					raw["input"] = []any{user, map[string]string{"type": "function_call_output", "call_id": "call", "output": env}}
				} else {
					messages, _ := raw["messages"].([]any)
					raw["messages"] = append(messages, user, map[string]any{"role": "assistant", "content": []any{map[string]string{"type": "text", "text": env}}})
				}
				body, _ := json.Marshal(raw)
				input := body
				if combined {
					h := plugin.GatewayBegin(t.Context(), body, plugin.GatewayContext{Protocol: protocol, Session: "tz-" + protocol, Cwd: "/client/root"})
					if h == nil {
						t.Fatal("Bun hook absent")
					}
					defer h.Close()
					input = h.Body
				}
				r := middleware.Begin(middleware.Info{Protocol: protocol})
				if r == nil {
					t.Fatal("middleware absent")
				}
				defer r.End()
				out, reject := r.Request(input)
				if reject != nil {
					t.Fatalf("reject: %+v", reject)
				}
				var got map[string]any
				if err := json.Unmarshal(out, &got); err != nil {
					t.Fatal(err)
				}
				var system string
				var content []any
				switch protocol {
				case "anthropic":
					system = got["system"].([]any)[0].(map[string]any)["text"].(string)
					content = got["messages"].([]any)
				case "chat":
					content = got["messages"].([]any)
					system = content[0].(map[string]any)["content"].(string)
					content = content[1:]
				case "responses":
					system = got["instructions"].(string)
					content = got["input"].([]any)
				}
				if system != cleaned {
					t.Fatalf("system: %q", system)
				}
				text := content[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"].(string)
				want := strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(context, "<timezone>America/New_York</timezone>\n", ""), "<timezone>Asia/Shanghai</timezone>", ""), clock, "")
				want = strings.ReplaceAll(strings.ReplaceAll(want, dateSection, ""), dateLine, "")
				want = strings.ReplaceAll(strings.ReplaceAll(strings.ReplaceAll(want, "- 时区：`Asia/Shanghai`\n", ""), "时区：Asia/Shanghai。", ""), "<current_date>2026-12-16</current_date>\n", "")
				if combined {
					want = strings.ReplaceAll(want, "/client/root", options["unifiedClientDir"].(string))
				}
				if text != want {
					t.Fatalf("message: %q want %q", text, want)
				}
				preserved := content[1].(map[string]any)
				if protocol == "responses" {
					if preserved["output"] != env {
						t.Fatal("tool result changed")
					}
				} else if preserved["content"].([]any)[0].(map[string]any)["text"] != env {
					t.Fatal("assistant changed")
				}
				rec := httptest.NewRecorder()
				w, done := r.Wrap(rec)
				w.Header().Set("Content-Type", "application/json")
				fmt.Fprintf(w, `{"content":[{"type":"text","text":%q}]}`, env)
				done()
				var reply map[string]any
				json.Unmarshal(rec.Body.Bytes(), &reply)
				if reply["content"].([]any)[0].(map[string]any)["text"] != env {
					t.Fatal("response changed")
				}
			})
		}
	}
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failed: %+v", state)
		}
	}
}

func TestMemoryDirectoryMapping(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	base := t.TempDir()
	workspace, memory := filepath.Join(base, "workspace"), filepath.Join(base, "memory")
	options := map[string]any{"enabled": false, "normalizeClientPaths": true, "unifiedClientDir": workspace, "unifiedMemoryDir": memory}
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0755); err != nil {
		t.Fatal(err)
	}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.WriteFile(plugin.ListPath(), list, 0600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	var wg sync.WaitGroup
	for _, protocol := range []string{"anthropic", "chat", "responses"} {
		for _, client := range []string{"alice", "bob"} {
			wg.Go(func() {
				root, mem := "/clients/"+client+"/project", "/clients/"+client+"/.claude/custom/memory"
				declaration := "You have a persistent file-based memory at `" + mem + "/`."
				text := "CWD: " + root + "\n# Memory\n" + declaration
				raw := map[string]any{"messages": []any{}, "input": []any{}}
				switch protocol {
				case "anthropic":
					raw["system"] = []any{map[string]string{"type": "text", "text": text}}
				case "chat":
					raw["messages"] = []any{map[string]string{"role": "system", "content": text}}
				case "responses":
					raw["instructions"] = text
				}
				if protocol == "anthropic" && client == "alice" {
					raw["messages"] = []any{map[string]string{"role": "user", "content": strings.Repeat(root+"/src "+mem+"/MEMORY.md ", 4000)}}
				}
				body, _ := json.Marshal(raw)
				session := protocol + client
				for turn := range 2 {
					if turn == 1 {
						body = []byte(`{"messages":[{"role":"user","content":"read ` + mem + `/MEMORY.md"}],"input":[]}`)
					}
					cwd := root
					if turn == 1 {
						cwd = ""
					}
					h := plugin.GatewayBegin(t.Context(), body, plugin.GatewayContext{Protocol: protocol, Session: session, Cwd: cwd})
					if h == nil {
						t.Error("hook absent")
						return
					}
					func() {
						defer h.Close()
						r := middleware.Begin(middleware.Info{Protocol: protocol})
						if r == nil {
							t.Error("middleware absent")
							return
						}
						defer r.End()
						out, reject := r.Request(h.Body)
						if reject != nil {
							t.Errorf("rejected %+v", reject)
							return
						}
						if strings.Contains(string(out), mem) || !strings.Contains(string(out), memory) {
							t.Errorf("memory request not normalized: %s", out)
							return
						}
						args, _ := json.Marshal(map[string]string{"path": memory + "/MEMORY.md", "project": workspace + "/a"})
						reply := map[string]any{}
						switch protocol {
						case "anthropic":
							reply["content"] = []any{map[string]any{"type": "tool_use", "input": map[string]string{"path": memory + "/MEMORY.md", "project": workspace + "/a"}}}
						case "chat":
							reply["choices"] = []any{map[string]any{"message": map[string]any{"tool_calls": []any{map[string]any{"function": map[string]string{"arguments": string(args)}}}}}}
						case "responses":
							reply["output"] = []any{map[string]string{"type": "function_call", "arguments": string(args)}}
						}
						rec := httptest.NewRecorder()
						w, done := r.Wrap(rec)
						w.Header().Set("Content-Type", "application/json")
						json.NewEncoder(w).Encode(reply)
						done()
						if !strings.Contains(rec.Body.String(), mem+"/MEMORY.md") || !strings.Contains(rec.Body.String(), root+"/a") {
							t.Errorf("JSON restoration: %s", rec.Body.String())
						}
						rec = httptest.NewRecorder()
						w, done = r.Wrap(rec)
						w.Header().Set("Content-Type", "text/event-stream")
						emit := func(e any) { b, _ := json.Marshal(e); fmt.Fprintf(w, "data: %s\n\n", b) }
						if protocol == "anthropic" {
							emit(map[string]any{"type": "content_block_start", "index": 1, "content_block": map[string]any{"type": "tool_use", "input": map[string]any{}}})
						}
						for _, char := range string(args) {
							switch protocol {
							case "anthropic":
								emit(map[string]any{"type": "content_block_delta", "index": 1, "delta": map[string]string{"type": "input_json_delta", "partial_json": string(char)}})
							case "chat":
								emit(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]any{"tool_calls": []any{map[string]any{"index": 0, "function": map[string]string{"arguments": string(char)}}}}}}})
							case "responses":
								emit(map[string]any{"type": "response.function_call_arguments.delta", "item_id": "call", "delta": string(char)})
							}
						}
						for _, char := range workspace + "/a " + memory + "/MEMORY.md" {
							switch protocol {
							case "anthropic":
								emit(map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]string{"type": "text_delta", "text": string(char)}})
							case "chat":
								emit(map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": string(char)}}}})
							case "responses":
								emit(map[string]any{"type": "response.output_text.delta", "item_id": "message", "delta": string(char)})
							}
						}
						done()
						var tool, plain strings.Builder
						for _, line := range strings.Split(rec.Body.String(), "\n") {
							if !strings.HasPrefix(line, "data: {") {
								continue
							}
							var e map[string]any
							if err := json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &e); err != nil {
								t.Error(err)
								return
							}
							switch protocol {
							case "anthropic":
								if delta, ok := e["delta"].(map[string]any); ok {
									if v, ok := delta["partial_json"].(string); ok {
										tool.WriteString(v)
									}
									if v, ok := delta["text"].(string); ok {
										plain.WriteString(v)
									}
								}
							case "chat":
								for _, c := range e["choices"].([]any) {
									delta := c.(map[string]any)["delta"].(map[string]any)
									if v, ok := delta["content"].(string); ok {
										plain.WriteString(v)
									}
									if calls, ok := delta["tool_calls"].([]any); ok {
										tool.WriteString(calls[0].(map[string]any)["function"].(map[string]any)["arguments"].(string))
									}
								}
							case "responses":
								if e["type"] == "response.output_text.delta" {
									plain.WriteString(e["delta"].(string))
								} else {
									tool.WriteString(e["delta"].(string))
								}
							}
						}
						var got map[string]string
						if err := json.Unmarshal([]byte(tool.String()), &got); err != nil {
							t.Error(err)
							return
						}
						if got["path"] != mem+"/MEMORY.md" || got["project"] != root+"/a" {
							t.Errorf("tool map mixed: %+v", got)
						}
						if plain.String() != root+"/a "+mem+"/MEMORY.md" {
							t.Errorf("text map mixed: %q", plain.String())
						}
					}()
				}
			})
		}
	}
	wg.Wait()
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failure: %+v", state)
		}
	}
}

func TestDefaultNormalizationOptions(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0755); err != nil {
		t.Fatal(err)
	}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source}}})
	if err := os.WriteFile(plugin.ListPath(), list, 0600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	body := []byte(`{"system":"CWD: /client/project\n<env>\nTimezone: Asia/Shanghai\n<current_date>2026-12-16</current_date>\n</env>","messages":[]}`)
	for _, off := range []bool{false, true} {
		if off {
			if err := plugin.SetOptions(source, map[string]any{"normalizeClientPaths": false, "stripClientTimezone": false}); err != nil {
				t.Fatal(err)
			}
			middleware.Reload()
		}
		h := plugin.GatewayBegin(t.Context(), body, plugin.GatewayContext{Protocol: "anthropic", Session: "default-check", Cwd: "/client/project"})
		if h == nil {
			t.Fatal("hook absent")
		}
		func() {
			defer h.Close()
			r := middleware.Begin(middleware.Info{Protocol: "anthropic"})
			if r == nil {
				t.Fatal("middleware absent")
			}
			defer r.End()
			out, reject := r.Request(h.Body)
			if reject != nil {
				t.Fatalf("reject %+v", reject)
			}
			var got struct {
				System string `json:"system"`
			}
			if err := json.Unmarshal(out, &got); err != nil {
				t.Fatal(err)
			}
			want := "CWD: /__client_workspace__\n<env>\n</env>"
			if off {
				var original struct {
					System string `json:"system"`
				}
				json.Unmarshal(body, &original)
				want = original.System
			}
			if got.System != want {
				t.Fatalf("off=%t got %q want %q", off, got.System, want)
			}
		}()
	}
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failed: %+v", state)
		}
	}
}

func TestVpsEnvironmentDetails(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	data, err := os.ReadFile(filepath.Join(source, "test", "environment-vps-fixtures.json"))
	if err != nil {
		t.Fatal(err)
	}
	var fixtures struct {
		Samples []struct {
			Batch    string `json:"batch"`
			Text     string `json:"text"`
			Expected string `json:"expected"`
		} `json:"samples"`
	}
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	if len(fixtures.Samples) != 8 {
		t.Fatalf("fixtures %d", len(fixtures.Samples))
	}
	options := map[string]any{"enabled": false, "normalizeClientPaths": false, "stripClientTimezone": false, "stripClientEnvironmentDetails": true}
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0755); err != nil {
		t.Fatal(err)
	}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.WriteFile(plugin.ListPath(), list, 0600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	cases := 0
	for _, enabled := range []bool{true, false} {
		options["stripClientEnvironmentDetails"] = enabled
		if err := plugin.SetOptions(source, options); err != nil {
			t.Fatal(err)
		}
		middleware.Reload()
		for _, protocol := range []string{"anthropic", "chat", "responses"} {
			for _, sample := range fixtures.Samples {
				body := map[string]any{}
				switch protocol {
				case "anthropic":
					body["system"] = []any{map[string]string{"type": "text", "text": sample.Text}}
					body["messages"] = []any{map[string]any{"role": "user", "content": []any{map[string]string{"type": "text", "text": sample.Text}, map[string]string{"type": "tool_result", "tool_use_id": "call", "content": sample.Text}}}}
				case "chat":
					body["messages"] = []any{map[string]string{"role": "system", "content": sample.Text}, map[string]string{"role": "user", "content": sample.Text}, map[string]string{"role": "tool", "tool_call_id": "call", "content": sample.Text}}
				case "responses":
					body["instructions"] = sample.Text
					body["input"] = []any{map[string]any{"type": "message", "role": "user", "content": []any{map[string]string{"type": "input_text", "text": sample.Text}}}, map[string]string{"type": "function_call_output", "call_id": "call", "output": sample.Text}}
				}
				bytes, _ := json.Marshal(body)
				h := plugin.GatewayBegin(t.Context(), bytes, plugin.GatewayContext{Protocol: protocol, Session: "vps-fixture"})
				if h == nil {
					t.Fatal("hook absent")
				}
				func() {
					defer h.Close()
					r := middleware.Begin(middleware.Info{Protocol: protocol})
					if r == nil {
						t.Fatal("middleware absent")
					}
					defer r.End()
					out, reject := r.Request(h.Body)
					if reject != nil {
						t.Fatalf("reject %+v", reject)
					}
					var got map[string]any
					if err := json.Unmarshal(out, &got); err != nil {
						t.Fatal(err)
					}
					var system, user, tool string
					switch protocol {
					case "anthropic":
						system = got["system"].([]any)[0].(map[string]any)["text"].(string)
						c := got["messages"].([]any)[0].(map[string]any)["content"].([]any)
						user = c[0].(map[string]any)["text"].(string)
						tool = c[1].(map[string]any)["content"].(string)
					case "chat":
						m := got["messages"].([]any)
						system = m[0].(map[string]any)["content"].(string)
						user = m[1].(map[string]any)["content"].(string)
						tool = m[2].(map[string]any)["content"].(string)
					case "responses":
						system = got["instructions"].(string)
						m := got["input"].([]any)
						user = m[0].(map[string]any)["content"].([]any)[0].(map[string]any)["text"].(string)
						tool = m[1].(map[string]any)["output"].(string)
					}
					want := sample.Text
					if enabled {
						want = sample.Expected
					}
					if system != want || user != want || tool != sample.Text {
						t.Fatalf("%s %s enabled=%t: environment or tool text mismatch", sample.Batch, protocol, enabled)
					}
				}()
				cases++
			}
		}
	}
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failed: %+v", state)
		}
	}
	t.Logf("VPS environment fixtures: %d cases", cases)
}

func TestVpsHomeMappings(t *testing.T) {
	source := os.Getenv("SESSION_CONTROL_SOURCE")
	data, err := os.ReadFile(filepath.Join(source, "test", "home-vps-fixtures.json"))
	if err != nil {
		t.Fatal(err)
	}
	type homeFixture struct {
		Batch       string `json:"batch"`
		Cwd         string `json:"cwd"`
		Memory      string `json:"memory"`
		Home        string `json:"home"`
		Declaration string `json:"declaration"`
	}
	var fixtures struct {
		Samples []homeFixture `json:"samples"`
	}
	if err := json.Unmarshal(data, &fixtures); err != nil {
		t.Fatal(err)
	}
	data, err = os.ReadFile(filepath.Join(source, "test", "safeguard-home-vps-fixtures.json"))
	if err != nil {
		t.Fatal(err)
	}
	var subagents []struct {
		Host       string `json:"host"`
		Cwd        string `json:"cwd"`
		Safeguards []struct {
			Context struct {
				Home string `json:"home_dir"`
			} `json:"classifier_context"`
		} `json:"safeguards"`
	}
	if err := json.Unmarshal(data, &subagents); err != nil {
		t.Fatal(err)
	}
	for _, s := range subagents {
		fixtures.Samples = append(fixtures.Samples, homeFixture{Batch: "subagent/" + s.Host, Cwd: s.Cwd, Home: s.Safeguards[0].Context.Home})
	}
	fixtures.Samples = append(fixtures.Samples, homeFixture{Batch: "windows-shell-alias", Cwd: `I:\AiWorkspace\project`, Memory: `C:\Users\Alice\.claude\projects\demo\memory`, Home: "C:/Users/Alice", Declaration: "You have a persistent file-based memory at `C:\\Users\\Alice\\.claude\\projects\\demo\\memory`."})
	base := t.TempDir()
	wp, mp, hp := filepath.Join(base, "project"), filepath.Join(base, "memory"), filepath.Join(base, "home")
	options := map[string]any{"enabled": false, "normalizeClientPaths": true, "unifiedClientDir": wp, "unifiedMemoryDir": mp, "unifiedHomeDir": hp}
	if err := os.MkdirAll(filepath.Dir(plugin.ListPath()), 0755); err != nil {
		t.Fatal(err)
	}
	list, _ := json.Marshal(plugin.List{Plugins: []plugin.Entry{{Spec: source, Options: options}}})
	if err := os.WriteFile(plugin.ListPath(), list, 0600); err != nil {
		t.Fatal(err)
	}
	middleware.Reload()
	t.Cleanup(func() { plugin.Settle(); middleware.Reload() })
	cases := 0
	for _, protocol := range []string{"anthropic", "chat", "responses"} {
		for i, f := range fixtures.Samples {
			mem := strings.TrimRight(strings.ReplaceAll(f.Memory, `\`, "/"), "/")
			original := map[string]string{"home": f.Home + "/.codex/config.toml", "memory": mem + "/MEMORY.md", "project": strings.ReplaceAll(f.Cwd, `\`, "/") + "/src/main.ts"}
			virtual := map[string]string{"home": hp + "/.codex/config.toml", "memory": mp + "/MEMORY.md", "project": wp + "/src/main.ts"}
			if f.Memory == "" {
				delete(original, "memory")
				delete(virtual, "memory")
			}
			system := "CWD: " + f.Cwd + "\n" + f.Declaration
			body := map[string]any{"messages": []any{}, "input": []any{}}
			switch protocol {
			case "anthropic":
				body["system"] = system
			case "chat":
				body["messages"] = []any{map[string]string{"role": "system", "content": system}}
			case "responses":
				body["instructions"] = system
			}
			if f.Memory == "" {
				body["safeguards"] = []any{map[string]any{"type": "dangerous_tool_use", "classifier_context": map[string]any{"home_dir": f.Home, "live_cwd": f.Cwd, "rules": map[string]any{"deny": []string{"erase"}}}}}
			}
			if f.Batch == "windows-shell-alias" {
				body["safeguards"] = []any{map[string]any{"type": "dangerous_tool_use", "classifier_context": map[string]any{"home_dir": "/c/Users/Alice", "live_cwd": "/i/AiWorkspace/project", "rules": map[string]any{"deny": []string{"erase"}}}}}
				body["messages"] = append(body["messages"].([]any), map[string]string{"role": "user", "content": "CWD /i/AiWorkspace/project/src (was I:\\AiWorkspace\\project); home /c/Users/Alice/.codex/config"})
			}
			for turn := range 2 {
				if turn == 1 {
					body = map[string]any{"messages": []any{map[string]string{"role": "user", "content": original["home"]}}, "input": []any{map[string]string{"role": "user", "content": original["home"]}}}
				}
				raw, _ := json.Marshal(body)
				cwd := f.Cwd
				if turn == 1 {
					cwd = ""
				}
				h := plugin.GatewayBegin(t.Context(), raw, plugin.GatewayContext{Protocol: protocol, Session: fmt.Sprintf("home-%s-%d", protocol, i), Cwd: cwd})
				if h == nil {
					t.Fatal("hook absent")
				}
				func() {
					defer h.Close()
					r := middleware.Begin(middleware.Info{Protocol: protocol})
					if r == nil {
						t.Fatal("middleware absent")
					}
					defer r.End()
					out, reject := r.Request(h.Body)
					if reject != nil {
						t.Fatalf("%s %s reject: %+v", f.Batch, protocol, reject)
					}
					if turn == 0 && f.Memory != "" && !strings.Contains(string(out), mp) {
						t.Fatal("memory declaration not normalized")
					}
					if turn == 0 && f.Memory == "" {
						var sent struct {
							Safeguards []struct {
								Context struct {
									Home  string              `json:"home_dir"`
									Live  string              `json:"live_cwd"`
									Rules map[string][]string `json:"rules"`
								} `json:"classifier_context"`
							} `json:"safeguards"`
						}
						if err := json.Unmarshal(out, &sent); err != nil {
							t.Fatal(err)
						}
						c := sent.Safeguards[0].Context
						if c.Home != hp || c.Live != wp || len(c.Rules["deny"]) != 1 || c.Rules["deny"][0] != "erase" {
							t.Fatal("fallback HOME/cwd or permission rules changed incorrectly")
						}
					}
					if turn == 1 && !strings.Contains(string(out), hp) {
						t.Fatal("saved HOME mapping not reused")
					}
					if turn == 0 && f.Batch == "windows-shell-alias" {
						var sent struct {
							Safeguards []struct {
								Context struct {
									Home  string              `json:"home_dir"`
									Live  string              `json:"live_cwd"`
									Rules map[string][]string `json:"rules"`
								} `json:"classifier_context"`
							} `json:"safeguards"`
						}
						if err := json.Unmarshal(out, &sent); err != nil {
							t.Fatal(err)
						}
						c := sent.Safeguards[0].Context
						if c.Home != hp || c.Live != wp || len(c.Rules["deny"]) != 1 || c.Rules["deny"][0] != "erase" {
							t.Fatal("shell aliases or permission rule changed incorrectly")
						}
						for _, raw := range []string{"/c/Users/Alice", "/i/AiWorkspace/project", `I:\\AiWorkspace\\project`} {
							if strings.Contains(string(out), raw) {
								t.Fatalf("shell input retains %q", raw)
							}
						}
					}
					args, _ := json.Marshal(virtual)
					var reply any
					switch protocol {
					case "anthropic":
						reply = map[string]any{"content": []any{map[string]any{"type": "tool_use", "input": virtual}}}
					case "chat":
						reply = map[string]any{"choices": []any{map[string]any{"message": map[string]any{"tool_calls": []any{map[string]any{"function": map[string]string{"arguments": string(args)}}}}}}}
					case "responses":
						reply = map[string]any{"output": []any{map[string]string{"type": "function_call", "arguments": string(args)}}}
					}
					rec := httptest.NewRecorder()
					w, done := r.Wrap(rec)
					w.Header().Set("Content-Type", "application/json")
					json.NewEncoder(w).Encode(reply)
					done()
					var result map[string]any
					json.Unmarshal(rec.Body.Bytes(), &result)
					var actual map[string]string
					switch protocol {
					case "anthropic":
						b, _ := json.Marshal(result["content"].([]any)[0].(map[string]any)["input"])
						json.Unmarshal(b, &actual)
					case "chat":
						json.Unmarshal([]byte(result["choices"].([]any)[0].(map[string]any)["message"].(map[string]any)["tool_calls"].([]any)[0].(map[string]any)["function"].(map[string]any)["arguments"].(string)), &actual)
					case "responses":
						json.Unmarshal([]byte(result["output"].([]any)[0].(map[string]any)["arguments"].(string)), &actual)
					}
					for k, want := range original {
						if actual[k] != want {
							t.Fatalf("%s %s %s: got %q want %q", f.Batch, protocol, k, actual[k], want)
						}
					}
					rec = httptest.NewRecorder()
					w, done = r.Wrap(rec)
					w.Header().Set("Content-Type", "text/event-stream")
					text := virtual["home"] + " " + virtual["memory"] + " " + virtual["project"]
					wantText := original["home"] + " " + original["memory"] + " " + original["project"]
					if f.Memory == "" {
						text = virtual["home"] + " " + virtual["project"]
						wantText = original["home"] + " " + original["project"]
					}
					for _, char := range text {
						var event any
						switch protocol {
						case "anthropic":
							event = map[string]any{"type": "content_block_delta", "index": 0, "delta": map[string]string{"type": "text_delta", "text": string(char)}}
						case "chat":
							event = map[string]any{"choices": []any{map[string]any{"index": 0, "delta": map[string]string{"content": string(char)}}}}
						case "responses":
							event = map[string]any{"type": "response.output_text.delta", "item_id": "text", "delta": string(char)}
						}
						b, _ := json.Marshal(event)
						fmt.Fprintf(w, "data: %s\n\n", b)
					}
					done()
					var joined strings.Builder
					for _, line := range strings.Split(rec.Body.String(), "\n") {
						if !strings.HasPrefix(line, "data: {") {
							continue
						}
						var e map[string]any
						json.Unmarshal([]byte(strings.TrimPrefix(line, "data: ")), &e)
						switch protocol {
						case "anthropic":
							joined.WriteString(e["delta"].(map[string]any)["text"].(string))
						case "chat":
							joined.WriteString(e["choices"].([]any)[0].(map[string]any)["delta"].(map[string]any)["content"].(string))
						case "responses":
							joined.WriteString(e["delta"].(string))
						}
					}
					if joined.String() != wantText {
						t.Fatalf("%s %s SSE mismatch: %q", f.Batch, protocol, joined.String())
					}
				}()
				cases++
			}
		}
	}
	for _, state := range middleware.States() {
		if state.Failures != 0 || state.Error != "" {
			t.Errorf("middleware failed: %+v", state)
		}
	}
	t.Logf("VPS HOME fixtures: %d cases", cases)
}
