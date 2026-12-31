// Command selfcheck proves the judge judges. It relabels Python's own
// results as Node's, with an empty overlay, and requires "same" everywhere
// and exit 0; then it spoils one thing at a time (a result deleted, a value
// changed, a results file gone) in each layer and requires exit 1 every time.
//
//	make selfcheck        (after make generate)
//
// Layer 7 has no Python results of its own yet, so its file here is made up:
// it checks how the judge reads one, not Python.
package main

import (
	"bytes"
	"cmp"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
)

const source = "@voqalize/agent-sdk"

type object = map[string]any

func main() {
	if err := run(); err != nil {
		fmt.Fprintln(os.Stderr, "selfcheck:", err)
		os.Exit(1)
	}
}

func run() error {
	work, err := filepath.Abs(filepath.Join("build", "selfcheck"))
	if err != nil {
		return err
	}
	if err := os.RemoveAll(work); err != nil {
		return err
	}
	clean := filepath.Join(work, "clean")
	if err := relabel(clean); err != nil {
		return err
	}
	bin := filepath.Join(work, "report")
	if out, err := exec.Command("go", "build", "-o", bin, "./cmd/report").CombinedOutput(); err != nil {
		return fmt.Errorf("go build: %v\n%s", err, out)
	}

	code, out, err := judge(bin, clean)
	if err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("Python relabelled as Node: exit %d, want 0\n%s", code, out)
	}
	n, err := allSame(filepath.Join(clean, "verdicts.json"))
	if err != nil {
		return err
	}
	fmt.Printf("Python relabelled as Node, empty overlay: exit 0, %s\n", n)

	// The same, with the JSON text of every app message in JavaScript's spelling.
	spelled := filepath.Join(work, "spelled")
	if err := os.CopyFS(spelled, os.DirFS(clean)); err != nil {
		return err
	}
	if err := respell(spelled); err != nil {
		return err
	}
	if code, out, err = judge(bin, spelled); err != nil {
		return err
	}
	if code != 0 || !strings.Contains(out, "only in how the JSON text inside it is spelled") {
		return fmt.Errorf("Python spelled as Node: exit %d, want 0 and the rule named\n%s", code, out)
	}
	if n, err = allSame(filepath.Join(spelled, "verdicts.json")); err != nil {
		return err
	}
	fmt.Printf("With JSON text spelled as JavaScript does, and its rule: exit 0, %s\n", n)

	failed, err := spoil(bin, work, clean, mutations())
	if err != nil {
		return err
	}
	more, err := spoil(bin, work, spelled, spelledMutations())
	if err != nil {
		return err
	}
	failed += more

	// The same, with the Stage's lines that hold words of the page as Node writes them.
	quiet := filepath.Join(work, "quiet")
	if err := os.CopyFS(quiet, os.DirFS(clean)); err != nil {
		return err
	}
	if err := hush(quiet); err != nil {
		return err
	}
	if code, out, err = judge(bin, quiet); err != nil {
		return err
	}
	if code != 0 {
		return fmt.Errorf("Python without the page's words: exit %d, want 0\n%s", code, out)
	}
	if n, err = allSame(filepath.Join(quiet, "verdicts.json")); err != nil {
		return err
	}
	fmt.Printf("Without the page's words above DEBUG, and its rule: exit 0, %s\n", n)
	if more, err = spoil(bin, work, quiet, quietMutations()); err != nil {
		return err
	}
	if failed += more; failed > 0 {
		return fmt.Errorf("%d spoiled runs were not judged right", failed)
	}
	return nil
}

// spoil spoils one thing at a time in copies of a folder that passes, and
// returns how many of them the judge did not judge right.
func spoil(bin, work, clean string, mutations []mutation) (int, error) {
	failed := 0
	for _, m := range mutations {
		dir := filepath.Join(work, "spoiled")
		if err := os.RemoveAll(dir); err != nil {
			return 0, err
		}
		if err := os.CopyFS(dir, os.DirFS(clean)); err != nil {
			return 0, err
		}
		if err := m.spoil(filepath.Join(dir, m.file)); err != nil {
			return 0, fmt.Errorf("%s: %w", m.name, err)
		}
		code, out, err := judge(bin, dir)
		if err != nil {
			return 0, err
		}
		switch {
		case code != 1:
			failed++
			fmt.Printf("  NOT CAUGHT (exit %d): %s\n", code, m.name)
		case !strings.Contains(out, m.want):
			failed++
			fmt.Printf("  WRONG REASON: %s: the output lacks %q\n%s", m.name, m.want, out)
		case m.errors == 0 && strings.Contains(out, "Result:"):
			failed++
			fmt.Printf("  READ ALL THE SAME: %s\n%s", m.name, out)
		case m.errors > 0 && !strings.Contains(out, "FAIL ("+plural(m.errors)+")"):
			failed++
			fmt.Printf("  MORE THAN THE ONE THING SPOILED: %s\n%s", m.name, out)
		default:
			fmt.Printf("  exit 1: %s\n", m.name)
		}
	}
	return failed, nil
}

func plural(n int) string {
	if n == 1 {
		return "1 error"
	}
	return fmt.Sprintf("%d errors", n)
}

// judge runs the report on a folder as relabel lays it out.
func judge(bin, dir string) (int, string, error) {
	at := func(p string) string { return filepath.Join(dir, p) }
	cmd := exec.Command(bin, "-lang", "node", "-overlay", at("differs.yaml"), "-pins", at("pins"), "-map", at("surface.yaml"),
		"-surface", at("node.json"), "-results", at("results"), "-python-results", at("python"), "-verdicts", at("verdicts.json"))
	out, err := cmd.CombinedOutput()
	var exit *exec.ExitError
	if errors.As(err, &exit) {
		return exit.ExitCode(), string(out), nil
	}
	return 0, string(out), err
}

// allSame checks that every verdict is "same" (every Node item: a target; a
// call that is not made: n/a),
// and says how many there are.
func allSame(path string) (string, error) {
	var v map[string]map[string]string
	if err := readJSON(path, &v); err != nil {
		return "", err
	}
	var counts []string
	for _, layer := range []string{"surface", "wire", "frames", "stage", "contract", "schemas", "calls"} {
		if len(v[layer]) == 0 {
			return "", fmt.Errorf("layer %s has no verdicts", layer)
		}
		for id, got := range v[layer] {
			if layer == "calls" && got == "n/a" {
				continue // no call: the judge says where that is right
			}
			if got != "same" {
				return "", fmt.Errorf("%s: %s is %q, want same", layer, id, got)
			}
		}
		counts = append(counts, fmt.Sprintf("%d %s", len(v[layer]), layer))
	}
	for id, got := range v["surface_target"] {
		if got != "target" {
			return "", fmt.Errorf("surface: %s is %q, want target", id, got)
		}
	}
	return "all same: " + strings.Join(counts, ", "), nil
}

// ─── Python as Node ──────────────────────────────────────────────────────────

func relabel(dir string) error {
	if err := os.MkdirAll(filepath.Join(dir, "pins"), 0o755); err != nil {
		return err
	}
	overlay := "language: node\nsource: \"" + source + "\"\n"
	if err := os.WriteFile(filepath.Join(dir, "differs.yaml"), []byte(overlay), 0o644); err != nil {
		return err
	}

	// Layer 1: the same names; a command-line flag in the flag format.
	var surface object
	if err := readJSON(filepath.Join("..", "generated", "surface", "python.json"), &surface); err != nil {
		return err
	}
	python := surface["source"].(string)
	surface["language"], surface["source"] = "node", source
	items := object{}
	for _, x := range surface["items"].([]any) {
		it := x.(object)
		id := it["id"].(string)
		items[id] = object{"status": "same", "node": id}
		if it["kind"] == "cli_flag" {
			sig, err := flagFormat(it["signature"].(string))
			if err != nil {
				return fmt.Errorf("%s: %w", id, err)
			}
			it["signature"] = sig
		}
	}
	if err := writeJSON(filepath.Join(dir, "node.json"), surface); err != nil {
		return err
	}
	// JSON is YAML.
	if err := writeJSON(filepath.Join(dir, "surface.yaml"), object{"python": python, "items": items}); err != nil {
		return err
	}

	// Layer 2: what frames.json records of Python's codec, as a result.
	var golden object
	if err := readJSON(filepath.Join("..", "generated", "golden", "frames.json"), &golden); err != nil {
		return err
	}
	var wire []any
	for _, x := range golden["cases"].([]any) {
		c := x.(object)
		r := object{"name": c["name"]}
		if c["decode_only"] == true {
			for from, to := range map[string]string{"expect": "decoded", "expect_error": "error", "expect_lenient": "decoded_lenient", "expect_lenient_error": "error_lenient"} {
				if v, ok := c[from]; ok {
					r[to] = v
				}
			}
		} else {
			r["hex"], r["decoded"] = c["hex"], c["decoded"]
		}
		wire = append(wire, r)
	}
	results := filepath.Join(dir, "results")
	if err := writeJSON(filepath.Join(results, "wire.json"), object{"source": source, "cases": wire}); err != nil {
		return err
	}

	// Layers 3 to 6: Python's own results.
	for _, name := range []string{"frames.json", "stage.json", "contract.json", "schemas.json"} {
		b, err := os.ReadFile(filepath.Join("..", "generated", "results", name))
		if err != nil {
			return fmt.Errorf("%w (make generate writes it)", err)
		}
		if err := write(filepath.Join(dir, "python", name), b); err != nil {
			return err
		}
		from, to := fmt.Sprintf("%q", python), fmt.Sprintf("%q", source)
		if bytes.Count(b, []byte(`"source": `+from)) != 1 {
			return fmt.Errorf("%s does not name its source, %s, once", name, from)
		}
		if err := write(filepath.Join(results, name), bytes.Replace(b, []byte(`"source": `+from), []byte(`"source": `+to), 1)); err != nil {
			return err
		}
	}

	return writeCalls(filepath.Join(results, "calls.json"), surface)
}

// writeCalls makes up a calls.json (layer 7) in which everything ran and
// agreed: every kit against every brain, on every scenario of Python's
// catalog. What a plain brain does not run has no call to compare.
func writeCalls(path string, surface object) error {
	var suite []struct {
		Name     string `json:"name"`
		NeedsRef bool   `json:"requires_reference"`
	}
	for _, x := range surface["items"].([]any) {
		if it := x.(object); it["id"] == "voqalize.conformance.CATALOG" {
			if err := json.Unmarshal([]byte(it["value"].(string)), &suite); err != nil {
				return err
			}
		}
	}
	aspects := []string{"verdict", "brain frames, Python kit", "brain frames, Go kit", "brain frames, Node kit", "driver frames, Python brain", "driver frames, Node brain"}
	var runs, groups []any
	for _, group := range []string{"reference", "plain"} {
		for _, kit := range []string{"python", "go", "node"} {
			for _, brain := range []string{"python", "node"} {
				run := object{"group": group, "kit": kit, "brain": brain, "exit": 0, "passed": len(suite), "failed": 0, "skipped": 0}
				if group == "plain" { // it does not greet, and knows no commands
					run["exit"], run["passed"], run["failed"], run["skipped"] = 1, 3, 1, 13
				}
				runs = append(runs, run)
			}
		}
		row := func(name string, verdict, call bool) object {
			cells := object{}
			for i, a := range aspects {
				status := "same"
				if i == 0 && !verdict || i > 0 && !call {
					status = "n/a"
				}
				cells[a] = object{"status": status}
			}
			return object{"name": name, "cells": cells}
		}
		scenarios := []any{row("(probe)", false, true)}
		for _, s := range suite {
			scenarios = append(scenarios, row(s.Name, true, group == "reference" || !s.NeedsRef))
		}
		groups = append(groups, object{"name": group, "scenarios": scenarios})
	}
	return writeJSON(path, object{"source": source, "repeats": 1, "aspects": aspects, "runs": runs, "groups": groups, "notes": []any{}, "errors": []any{}})
}

// flagFormat writes a Python flag's signature in the format a language's
// lister uses (CONTRACT.md, "CLI"). Python's own flags need only these.
func flagFormat(sig string) (string, error) {
	if !strings.Contains(sig, "names=") {
		return sig, nil // a positional: the same in both
	}
	f := map[string]string{}
	for _, tok := range strings.Fields(sig) {
		k, v, _ := strings.Cut(tok, "=")
		f[k] = v
	}
	typ, def := "string", `""`
	switch {
	case f["action"] == "storetrue":
		typ, def = "bool", "false"
	case f["type"] == "int":
		typ, def = "int", f["default"]
	case f["type"] == "float":
		typ, def = "float64", f["default"]
	case f["type"] != "" || f["action"] != "":
		return "", fmt.Errorf("cannot write flag %q in the flag format", sig)
	case f["default"] != "":
		def = `"` + strings.Trim(f["default"], "'") + `"`
	}
	return fmt.Sprintf("names=%s type=%s default=%s", f["names"], typ, def), nil
}

// ─── Spoiling it ─────────────────────────────────────────────────────────────

type mutation struct {
	name, file string
	spoil      func(path string) error
	want       string // the output must name this
	errors     int    // how many errors the report must count; 0: the judge must refuse to read the file; -1: any
}

func mutations() []mutation {
	first := func(m object, key string) object { return m[key].([]any)[0].(object) }
	dropFirst := func(key string) func(object) {
		return func(m object) { m[key] = m[key].([]any)[1:] }
	}
	const (
		wire, frames, stage, con, calls = "results/wire.json", "results/frames.json", "results/stage.json", "results/contract.json", "results/calls.json"
		tools                           = "results/schemas.json"
	)
	// one item of the interface
	item := func(id string, f func(it object)) func(string) error {
		return edit(func(m object) {
			for _, x := range m["items"].([]any) {
				if it := x.(object); it["id"] == id {
					f(it)
				}
			}
		})
	}
	const retry = "voqalize.sdk.voice._RETRY_TEXT"
	return []mutation{
		{"interface: a name deleted", "node.json", edit(func(m object) {
			m["items"] = slices.DeleteFunc(m["items"].([]any), func(x any) bool { return x.(object)["id"] == "voqalize.sdk.Session.end" })
		}), "missing target", 1},
		{"interface: a name of another kind", "node.json", edit(func(m object) {
			for _, x := range m["items"].([]any) {
				if x.(object)["id"] == "voqalize.sdk.Session.end" {
					x.(object)["kind"] = "class"
				}
			}
		}), "kind mismatch", 1},
		{"interface: a name that is only a stub", "node.json", edit(func(m object) {
			for _, x := range m["items"].([]any) {
				if x.(object)["id"] == "voqalize.sdk.Session.end" {
					x.(object)["stub"] = true
				}
			}
		}), "stub", 1},
		{"interface: one character of the retry note", "node.json", edit(func(m object) {
			for _, x := range m["items"].([]any) {
				if it := x.(object); it["id"] == "voqalize.sdk.voice._RETRY_TEXT" {
					it["value"] = strings.Replace(it["value"].(string), ",", "", 1)
				}
			}
		}), "value differs", 1},
		{"interface: the retry note has no value", "node.json", item(retry, func(it object) { delete(it, "value") }), "value differs", 1},
		{"interface: the retry note is not a constant", "node.json", item(retry, func(it object) { it["kind"] = "attribute" }), "value differs", 1},
		{"interface: another package's", "node.json", edit(func(m object) { m["source"] = source + "-go@1.0.0" }), "input", 1},
		{"interface: the file gone", "node.json", os.Remove, "no such file", 0},

		{"wire: a result deleted", wire, edit(dropFirst("cases")), "missing wire result", 1},
		{"wire: a byte changed", wire, edit(func(m object) {
			for _, x := range m["cases"].([]any) {
				if h, ok := x.(object)["hex"].(string); ok && len(h) > 4 {
					x.(object)["hex"] = h[:len(h)-1] + map[bool]string{true: "1", false: "0"}[h[len(h)-1] == '0']
					return
				}
			}
		}), "golden differs", 1},
		{"wire: 0 for -0.0", wire, replace(`"neg_zero": -0.0`, `"neg_zero": 0`), "golden differs", 1},
		{"wire: a crash where Python refuses the bytes", wire, edit(func(m object) {
			for _, x := range m["cases"].([]any) {
				if c := x.(object); c["error"] != nil {
					c["error"] = "[runner] TypeError: codec is not a function"
					return
				}
			}
		}), "runner trouble", 1},
		{"wire: a second document", wire, add("{}"), "wire.json", 0},
		{"wire: the file gone", wire, os.Remove, "wire.json is absent", 1},

		{"frames: a result deleted", frames, edit(dropFirst("cases")), "missing case result", 1},
		{"frames: a value changed", frames, edit(func(m object) { first(m, "cases")["ended"] = "hung" }), "case differs", 1},
		{"frames: a session that returned too early", frames, edit(func(m object) {
			first(first(m, "cases"), "steps")["returned"] = true
		}), "session returned: want false, got true", 1},
		{"frames: a second document", frames, add("{}"), "trailing data", 0},
		{"frames: a repeated key", frames, replace(`"source":`, `"source": "x", "source":`), "repeated key", 0},
		{"frames: the file gone", frames, os.Remove, "frames.json is absent", 1},

		{"stage: a result deleted", stage, edit(dropFirst("cases")), "missing stage case result", 1},
		{"stage: a value changed", stage, edit(func(m object) {
			first(first(m, "cases"), "steps")["events"] = []any{"spoiled"}
		}), "stage case differs", 1},
		{"stage: a result listed pending instead", stage, edit(func(m object) {
			m["pending"] = []any{object{"name": first(m, "cases")["name"], "why": "not written yet"}}
			dropFirst("cases")(m)
		}), "stage case listed pending", 2},
		{"stage: a merge conflict's end", stage, add(">>>>>>> branch"), "stage.json", 0},
		{"stage: the file gone", stage, os.Remove, "stage.json is absent", 1},

		{"contract: a result deleted", con, edit(dropFirst("runs")), "missing contract result", 1},
		{"contract: a value changed", con, edit(func(m object) {
			first(first(m, "runs"), "steps")["context"] = []any{"spoiled"}
		}), "contract differs", 1},
		{"contract: 0 for -0.0 in a request", con, replace(`"nz": -0.0`, `"nz": 0`), "contract differs", 1},
		{"contract: a key in capitals", con, replace(`"source":`, `"SOURCE":`), "unknown field", 0},
		{"contract: the file gone", con, os.Remove, "contract.json is absent", 1},

		{"schemas: a result deleted", tools, edit(dropFirst("cases")), "missing tool schema", 1},
		{"schemas: a default gone", tools, argument("DefInt", "openai", func(v object) { delete(v, "default") }), "tool schema differs", 1},
		{"schemas: a null default gone", tools, argument("DefNone", "gemini", func(v object) { delete(v, "default") }), "tool schema differs", 1},
		{"schemas: another default", tools, argument("DefStr", "gemini", func(v object) { v["default"] = "others" }), "tool schema differs", 1},
		{"schemas: a limit gone", tools, argument("IntGeLe", "gemini", func(v object) { delete(v, "minimum") }), "tool schema differs", 1},
		{"schemas: zod's limit in place of a real one", tools, argument("IntGeLe", "openai", func(v object) { v["maximum"] = json.Number("9007199254740991") }), "tool schema differs", 1},
		{"schemas: a description gone", tools, argument("Described", "openai", func(v object) { delete(v, "description") }), "tool schema differs", 1},
		{"schemas: an enum value gone", tools, argument("ReqLit", "gemini", func(v object) { v["enum"] = []any{"soft"} }), "tool schema differs", 1},
		{"schemas: the names of a map gone", tools, argument("KeyLit", "openai", func(v object) { v["propertyNames"] = object{"type": "string"} }), "tool schema differs", 1},
		{"schemas: one name of a map gone", tools, argument("KeyLit", "gemini", func(v object) { v["propertyNames"] = object{"type": "string", "enum": []any{"soft"}} }), "tool schema differs", 1},
		{"schemas: names of another type", tools, argument("KeyEvent", "openai", func(v object) { v["propertyNames"].(object)["type"] = "string" }), "tool schema differs", 1},
		{"schemas: other fields allowed", tools, declared("Act", "openai", func(d object) { d["parameters"].(object)["additionalProperties"] = object{} }), "tool schema differs", 1},
		{"schemas: other fields not refused", tools, declared("Act", "openai", func(d object) { delete(d["parameters"].(object), "additionalProperties") }), "tool schema differs", 1},
		{"schemas: any value no longer taken", tools, argument("KeyLitOne", "gemini", func(v object) { v["additionalProperties"] = object{"type": "string"} }), "tool schema differs", 1},
		{"schemas: null no longer taken", tools, argument("ReqOptLit", "openai", func(v object) { v["anyOf"] = v["anyOf"].([]any)[:1] }), "tool schema differs", 1},
		{"schemas: no longer required", tools, declared("ReqLit", "openai", func(d object) { delete(d["parameters"].(object), "required") }), "tool schema differs", 1},
		{"schemas: another name for the tool", tools, declared("ReqLit", "gemini", func(d object) { d["name"] = "shows" }), "tool schema differs", 1},
		{"schemas: a tool that could not be declared", tools, edit(func(m object) { first(m, "cases")["gemini"] = "[runner] Error: no such type" }), "runner trouble", 1},
		{"schemas: one API not told", tools, edit(func(m object) { delete(first(m, "cases"), "openai") }), "tool schema differs", 1},
		{"schemas: a key nothing reads", tools, edit(func(m object) { first(m, "cases")["openAI"] = object{} }), "unknown field", 0},
		{"schemas: the file gone", tools, os.Remove, "schemas.json is absent", 1},

		{"calls: a result deleted", calls, edit(func(m object) {
			g := first(m, "groups")
			g["scenarios"] = g["scenarios"].([]any)[:17]
		}), "missing call result", 1},
		{"calls: a value changed", calls, edit(func(m object) {
			first(first(m, "groups"), "scenarios")["cells"].(object)["brain frames, Node kit"] = object{"status": "differs", "detail": "spoiled"}
		}), "call differs", 1},
		{"calls: nothing compared", calls, edit(func(m object) {
			for _, c := range first(first(m, "groups"), "scenarios")["cells"].(object) {
				c.(object)["status"] = "n/a"
			}
		}), "nothing was compared", 5},
		{"calls: no run", calls, edit(func(m object) { m["runs"] = []any{} }), "conformance run", 12},
		{"calls: a run that failed", calls, edit(func(m object) { first(m, "runs")["exit"] = 1 }), "conformance run", 1},
		{"calls: the file gone", calls, os.Remove, "calls.json is absent", 1},

		{"a results file nothing reads", "results/frames2.json", add("{}"), "frames2.json", 0},
		{"a pin no layer reads", "pins/frame/overlap.json", add("{}"), "nothing reads this", 0},
		{"another SDK's results", frames, edit(func(m object) { m["source"] = "voqalize-agent-sdk 0.18.0" }), "case source", 1},
		{"Python fails a case", "python/stage.json", edit(func(m object) {
			first(first(m, "cases"), "steps")["events"] = []any{"spoiled"}
		}), "stage case python fails", 1},
		{"Python's results gone", "python/contract.json", os.Remove, "Python's contract.json is absent", 1},
		{"a layer marked pending that has results", "differs.yaml", func(p string) error {
			f, err := os.OpenFile(p, os.O_APPEND|os.O_WRONLY, 0)
			if err != nil {
				return err
			}
			_, err = f.WriteString("layers:\n  frames: {pending: 1, reason: \"no runner yet\"}\n")
			return errors.Join(err, f.Close())
		}, "pending but has results", 1},
	}
}

// declared changes what one API is told of one tool of layer 6.
func declared(name, api string, f func(declaration object)) func(string) error {
	return edit(func(m object) {
		for _, x := range m["cases"].([]any) {
			if c := x.(object); c["name"] == name {
				f(c[api].(object))
			}
		}
	})
}

// argument changes the schema of such a tool's one field, v.
func argument(name, api string, f func(v object)) func(string) error {
	return declared(name, api, func(d object) {
		parameters := d["parameters"]
		if api == "gemini" {
			parameters = d["parametersJsonSchema"].(object)["properties"].(object)["args"]
		}
		f(parameters.(object)["properties"].(object)["v"].(object))
	})
}

// respell takes the spaces out of the JSON text of every app message written
// in layer 3, and turns the rule on that accepts it.
func respell(dir string) error {
	f, err := os.OpenFile(filepath.Join(dir, "differs.yaml"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	_, err = f.WriteString("rules:\n  json_text_by_value: {reason: \"spelled as JavaScript does\"}\n")
	if err := errors.Join(err, f.Close()); err != nil {
		return err
	}
	return appData(func(text string) string {
		var b bytes.Buffer
		if json.Compact(&b, []byte(text)) != nil {
			return text
		}
		return b.String()
	})(filepath.Join(dir, "results", "frames.json"))
}

// appData changes the JSON text of every app message written in layer 3.
func appData(f func(string) string) func(string) error {
	return edit(func(m object) {
		for _, c := range m["cases"].([]any) {
			for _, s := range c.(object)["steps"].([]any) {
				frames, _ := s.(object)["frames"].([]any)
				for _, fr := range frames {
					if body, ok := fr.(object)["rtvi"].(object); ok {
						if text, ok := body["data"].(string); ok {
							body["data"] = f(text)
						}
					}
				}
			}
		}
	})
}

// spelledMutations spoil what respell made: the rule accepts another spelling
// and nothing else.
func spelledMutations() []mutation {
	const frames = "results/frames.json"
	// {"n":1} is in one case only.
	one := func(to string) func(string) error {
		return appData(func(text string) string {
			if text == `{"n":1}` {
				return to
			}
			return text
		})
	}
	return []mutation{
		{"frames: another spelling, without the rule", "differs.yaml", replace("json_text_by_value", "spoken_text_at_debug"), "case differs", -1},
		{"frames: another value in the text", frames, one(`{"n":2}`), "case differs", 1},
		{"frames: a value a little off in the text", frames, one(`{"n":1.0000000000000000001}`), "case differs", 1},
		{"frames: another key in the text", frames, one(`{"m":1}`), "case differs", 1},
		{"frames: a key more in the text", frames, one(`{"n":1,"m":1}`), "case differs", 1},
		{"frames: two keys in another order", frames, appData(func(text string) string {
			return strings.Replace(text, `"item_id":"sku-1","qty":2`, `"qty":2,"item_id":"sku-1"`, 1)
		}), "case differs", 1},
		{"frames: text that is no JSON", frames, one(`{"n":1`), "case differs", 1},
	}
}

// hushed are the lines of the Stage cases page_words and no_mirror that hold
// words of the page, and what a language with the rule writes above DEBUG. By
// hand, so that they do not come from the rule that they check.
var hushed = map[string]string{
	"WARNING stage: the page runs contract 7 (r) this brain 9), this brain 1":                                      "WARNING stage: the page runs another contract, this brain 1",
	`WARNING stage: no event "it's an 'event'" in the spec; ignored`:                                               "WARNING stage: no such event in the spec; ignored",
	"WARNING stage: cart.changed came with no mirror to fold it into":                                              "WARNING stage: an event came with no mirror to fold it into",
	"INFO stage: c1 answered as my.move, minted for core.show":                                                     "INFO stage: c1 answered as another move, minted for core.show",
	"INFO stage: result for c1); x (move) unknown; ignored) unknown; ignored":                                      "INFO stage: result for an unknown call; ignored",
	"INFO stage: result for c1 (my.move) after it was answered; ignored":                                           "INFO stage: result for c1 after it was answered; ignored",
	`INFO stage: c1 core.show -> refused refused ["it's] [0 ms", 'b'] [3 ms acting; clock; sent to answered 0 ms]`: "INFO stage: c1 core.show -> refused refused arguments [3 ms acting; clock; sent to answered 0 ms]",
	"INFO stage: c2 core.show -> partial (late) refused ['target'] [0 ms acting]":                                  "INFO stage: c2 core.show -> partial (late) refused arguments [0 ms acting]",
}

// hushedToo are the same lines of the other cases.
var hushedToo = map[string]string{
	"INFO stage: c1 answered as core.page, minted for core.show":                   "INFO stage: c1 answered as another move, minted for core.show",
	"INFO stage: c1 answered as other.move, minted for core.page":                  "INFO stage: c1 answered as another move, minted for core.page",
	"INFO stage: c4 answered as core.page, minted for core.show":                   "INFO stage: c4 answered as another move, minted for core.show",
	"INFO stage: result for c1 (core.page) after it was answered; ignored":         "INFO stage: result for c1 after it was answered; ignored",
	"INFO stage: result for c1 (shop.filter) after it was answered; ignored":       "INFO stage: result for c1 after it was answered; ignored",
	"INFO stage: result for c2 (core.show) after it was answered; ignored":         "INFO stage: result for c2 after it was answered; ignored",
	"INFO stage: result for c2 (core.show) unknown; ignored":                       "INFO stage: result for an unknown call; ignored",
	"INFO stage: result for c3 (core.show) after it was answered; ignored":         "INFO stage: result for c3 after it was answered; ignored",
	"INFO stage: result for c4 (core.show) after it was answered; ignored":         "INFO stage: result for c4 after it was answered; ignored",
	"INFO stage: result for c9 (core.show) unknown; ignored":                       "INFO stage: result for an unknown call; ignored",
	"WARNING stage: no event 'nope' in the spec; ignored":                          "WARNING stage: no such event in the spec; ignored",
	"WARNING stage: no event 'nope.changed' in the spec; ignored":                  "WARNING stage: no such event in the spec; ignored",
	"WARNING stage: the page runs contract -1 (older), this brain 1":               "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract -1 (r), this brain 1":                   "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract 0 (old), this brain 1":                  "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract 0 (r), this brain 1":                    "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract 2 (new), this brain 1":                  "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract 2 (old), this brain 1":                  "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract 2 (Ünï 1.0 😀), this brain 1":            "WARNING stage: the page runs another contract, this brain 1",
	"WARNING stage: the page runs contract 99999999999999999999 (r), this brain 1": "WARNING stage: the page runs another contract, this brain 1",
}

// hush writes the lines of layer 4 without the page's words, and turns the rule
// on that accepts it.
func hush(dir string) error {
	f, err := os.OpenFile(filepath.Join(dir, "differs.yaml"), os.O_APPEND|os.O_WRONLY, 0)
	if err != nil {
		return err
	}
	_, err = f.WriteString("rules:\n  page_words_at_debug: {reason: \"no words of the page above DEBUG\"}\n")
	if err := errors.Join(err, f.Close()); err != nil {
		return err
	}
	return stageLog(func(log []any) []any {
		out := []any{}
		for _, line := range log {
			short := cmp.Or(hushed[line.(string)], hushedToo[line.(string)])
			if short == "" {
				out = append(out, line)
				continue
			}
			_, text, _ := strings.Cut(line.(string), " ")
			out = append(out, short, "DEBUG "+text)
		}
		return out
	})(filepath.Join(dir, "results", "stage.json"))
}

// stageLog changes the log of every step of layer 4.
func stageLog(f func([]any) []any) func(string) error {
	return edit(func(m object) {
		for _, c := range m["cases"].([]any) {
			for _, s := range c.(object)["steps"].([]any) {
				if log, ok := s.(object)["log"].([]any); ok {
					s.(object)["log"] = f(log)
				}
			}
		}
	})
}

// quietMutations spoil what hush made: the rule takes the page's words out,
// and nothing else.
func quietMutations() []mutation {
	const stage = "results/stage.json"
	all := []mutation{
		{"stage: no words of the page, without the rule", "differs.yaml", replace("page_words_at_debug", "spoken_text_at_debug"), "case differs", -1},
	}
	// One line of the case page_words becomes these: none, to leave it out.
	one := func(name, line string, to ...any) mutation {
		return mutation{"stage: " + name, stage, func(path string) error {
			found := false
			err := stageLog(func(log []any) []any {
				at := slices.Index(log, any(line))
				if at < 0 || found {
					return log
				}
				found = true
				return slices.Replace(slices.Clone(log), at, at+1, to...)
			})(path)
			if err == nil && !found {
				return fmt.Errorf("no log line %q", line)
			}
			return err
		}, "case differs", 1}
	}
	for full, short := range hushed {
		level, text, _ := strings.Cut(short, " ")
		_, words, _ := strings.Cut(full, " ")
		debug := "DEBUG " + words
		other := map[string]string{"INFO": "WARNING", "WARNING": "INFO"}[level]
		cut := text[:strings.LastIndex(text, " ")]
		all = append(all,
			one("the page's words are back: "+text, short, full),
			one("another level: "+text, short, other+" "+text),
			one("at DEBUG: "+text, short, "DEBUG "+text),
			one("a word less: "+text, short, level+" "+cut),
			one("the line is gone: "+text, short),
			one("the line at DEBUG is gone: "+text, debug),
			one("the line at DEBUG lost the words: "+text, debug, "DEBUG "+text),
			one("the line at DEBUG comes first: "+text, short, debug, short),
		)
	}
	return all
}

// replace changes the first of some text in a file; the text must be there.
func replace(from, to string) func(string) error {
	return func(path string) error {
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		if !bytes.Contains(b, []byte(from)) {
			return fmt.Errorf("%s does not hold %s", path, from)
		}
		return write(path, bytes.Replace(b, []byte(from), []byte(to), 1))
	}
}

// add writes text at a file's end, making the file if there is none.
func add(text string) func(string) error {
	return func(path string) error {
		b, err := os.ReadFile(path)
		if err != nil && !errors.Is(err, os.ErrNotExist) {
			return err
		}
		return write(path, append(b, text...))
	}
}

func edit(f func(object)) func(string) error {
	return func(path string) error {
		b, err := os.ReadFile(path)
		if err != nil {
			return err
		}
		// A Stage result may hold half of a surrogate pair, which
		// encoding/json would replace: hide the escapes from it.
		escape, hidden := []byte(`\ud`), []byte(`\u0001d`)
		var m object
		if err := decode(bytes.ReplaceAll(b, escape, hidden), &m); err != nil {
			return err
		}
		f(m)
		if b, err = json.Marshal(m); err != nil {
			return err
		}
		return write(path, bytes.ReplaceAll(b, hidden, escape))
	}
}

func readJSON(path string, v any) error {
	b, err := os.ReadFile(path)
	if err != nil {
		return err
	}
	return decode(b, v)
}

func decode(b []byte, v any) error {
	dec := json.NewDecoder(bytes.NewReader(b))
	dec.UseNumber()
	return dec.Decode(v)
}

func writeJSON(path string, v any) error {
	b, err := json.MarshalIndent(v, "", "  ")
	if err != nil {
		return err
	}
	return write(path, append(b, '\n'))
}

func write(path string, b []byte) error {
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return err
	}
	return os.WriteFile(path, b, 0o644)
}
