package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// The clean fixture's layer 6: two tools the same in meaning though not in
// spelling, and one accepted difference (pinned).
func TestSchemasClean(t *testing.T) {
	r := analyze(loadClean(t))
	if !r.OK() {
		t.Fatalf("errors: %v", r.Problems)
	}
	if got := r.SchemaCounts; got[CaseSame] != 2 || got[CaseExempt] != 1 {
		t.Fatalf("counts = %v", got)
	}
	if len(r.SchemaNotes) != 1 || !strings.Contains(r.SchemaNotes[0], "`tone`: Go names the tones") {
		t.Fatalf("notes = %v", r.SchemaNotes)
	}
}

func TestSchemasErrors(t *testing.T) {
	overlay := func(from, to string) func(*testing.T, Paths) {
		return func(t *testing.T, p Paths) {
			b, err := os.ReadFile(p.Overlay)
			if err != nil || !strings.Contains(string(b), from) {
				t.Fatalf("%s: %v", from, err)
			}
			if err := os.WriteFile(p.Overlay, []byte(strings.Replace(string(b), from, to, 1)), 0o644); err != nil {
				t.Fatal(err)
			}
		}
	}
	// v is the field of the n-th tool's arguments, as OpenAI is told of it.
	results := func(f func(cases []any, v func(n int) map[string]any)) func(*testing.T, Paths) {
		return func(t *testing.T, p Paths) {
			editJSON(t, p.result("schemas"), func(m map[string]any) {
				cases := m["cases"].([]any)
				f(cases, func(n int) map[string]any {
					parameters := cases[n].(map[string]any)["openai"].(map[string]any)["parameters"].(map[string]any)
					return parameters["properties"].(map[string]any)["v"].(map[string]any)
				})
			})
		}
	}
	const tone = "  tone: {reason: \"Go names the tones in the description (a fixture reason)\"}\n"
	for _, tc := range []struct {
		name      string
		edit      func(*testing.T, Paths)
		class, id string
	}{
		{"a limit gone", results(func(_ []any, v func(int) map[string]any) { delete(v(0), "minimum") }), ClassSchemaDiffers, "count"},
		{"a tool twice", results(func(c []any, _ func(int) map[string]any) { c[1].(map[string]any)["name"] = "count" }), ClassSchemaStale, "count"},
		{"a tool of no case", results(func(c []any, _ func(int) map[string]any) { c[1].(map[string]any)["name"] = "other" }), ClassSchemaStale, "other"},
		{"a tool not declared", results(func(c []any, _ func(int) map[string]any) { c[1].(map[string]any)["name"] = "other" }), ClassSchemaMissing, "note"},
		{"a runner that failed", results(func(c []any, _ func(int) map[string]any) { c[0].(map[string]any)["gemini"] = "[runner] Error: no" }), ClassRunner, "count"},
		{"a runner that failed on an accepted one", results(func(c []any, _ func(int) map[string]any) { c[2].(map[string]any)["gemini"] = "[runner] Error: no" }), ClassRunner, "tone"},
		{"not what the pin holds", results(func(_ []any, v func(int) map[string]any) { v(2)["description"] = "The tone." }), ClassSchemaPinDiffers, "tone"},
		{"accepted and the same", results(func(c []any, v func(int) map[string]any) {
			enum := []any{"soft", "firm"}
			v(2)["enum"] = enum
			args := c[2].(map[string]any)["gemini"].(map[string]any)["parametersJsonSchema"].(map[string]any)["properties"].(map[string]any)["args"]
			args.(map[string]any)["properties"].(map[string]any)["v"].(map[string]any)["enum"] = enum
		}), ClassSchemaSameExempt, "tone"},
		{"accepted without a pin", func(t *testing.T, p Paths) { os.Remove(filepath.Join(p.Pins, "schemas", "tone.json")) }, ClassSchemaPinMissing, "tone"},
		{"no longer accepted", overlay("schemas:\n"+tone, ""), ClassSchemaPinStale, "tone"},
		{"an accepted tool of no case", overlay(tone, tone+"  other: {reason: \"a reason that is long enough\"}\n"), ClassStaleOverlay, "other"},
		{"no reason", overlay("Go names the tones in the description (a fixture reason)", "later"), ClassOverlay, "tone"},
		{"Python's from another release", func(t *testing.T, p Paths) {
			editJSON(t, p.python("schemas"), func(m map[string]any) { m["source"] = "voqalize-agent-sdk 0.17.0" })
		}, ClassSchemaSource, ""},
		{"no case at all", func(t *testing.T, p Paths) {
			editJSON(t, p.python("schemas"), func(m map[string]any) { m["cases"] = []any{} })
		}, ClassSchemaMissing, ""},
	} {
		t.Run(tc.name, func(t *testing.T) {
			_, p := copyClean(t)
			tc.edit(t, p)
			in, err := loadInputs(p)
			if err != nil {
				t.Fatal(err)
			}
			found := false
			r := analyze(in)
			for _, problem := range r.Problems {
				found = found || problem.Class == tc.class && problem.ID == tc.id
			}
			if !found || r.OK() {
				t.Errorf("want %s on %q, got %v", tc.class, tc.id, r.Problems)
			}
		})
	}
}
