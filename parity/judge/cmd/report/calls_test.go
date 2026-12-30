package main

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/voqalize/voqalize-node/parity/judge/internal/calltrace"
)

// A differing cell and a bench error are layer 7 errors; the report still
// renders the table.
func TestCallsDiffersIsAnError(t *testing.T) {
	dir, p := copyClean(t)
	b, _ := os.ReadFile(p.result("calls"))
	s := strings.Replace(string(b),
		`{"name": "greeting", "cells": {"verdict": {"status": "same"}, "brain frames, Python kit": {"status": "same"}`,
		`{"name": "greeting", "cells": {"verdict": {"status": "same"}, "brain frames, Python kit": {"status": "differs", "detail": "event 2 of 3/3 differs:\n  a: x\n  b: y"}`, 1)
	s = strings.Replace(s, `"errors": []`, `"errors": ["plain/python-kit/python-brain: 3 connections for 2 expected"]`, 1)
	if s == string(b) {
		t.Fatal("fixture did not change")
	}
	os.WriteFile(p.result("calls"), []byte(s), 0o644)
	code, md, stderr := runPaths(t, dir, p)
	if code != 1 {
		t.Fatalf("exit %d, want 1; stderr: %s", code, stderr)
	}
	for _, want := range []string{
		"Result: FAIL (2 errors)",
		"1 of 126 cells differ",
		"| greeting | same | differs | same | same | same |",
		"call differs: `reference/greeting`: brain frames, Python kit: event 2 of 3/3 differs: / a: x / b: y",
		"calls bench: plain/python-kit/python-brain: 3 connections for 2 expected",
	} {
		if !strings.Contains(md, want) {
			t.Errorf("report.md lacks %q:\n%s", want, md)
		}
	}
}

// calls.json is read strictly.
func TestCallsStrict(t *testing.T) {
	for name, edit := range map[string][2]string{
		"unknown key":    {`"repeats": 1,`, `"repeats": 1, "extra": 1,`},
		"unknown status": {`"verdict": {"status": "n/a"}`, `"verdict": {"status": "maybe"}`},
		"unknown aspect": {`"verdict": {"status": "n/a"}`, `"verdicts": {"status": "n/a"}`},
	} {
		t.Run(name, func(t *testing.T) {
			dir, p := copyClean(t)
			b, _ := os.ReadFile(p.result("calls"))
			s := strings.Replace(string(b), edit[0], edit[1], 1)
			if s == string(b) {
				t.Fatal("fixture did not change")
			}
			os.WriteFile(p.result("calls"), []byte(s), 0o644)
			if code, _, stderr := runPaths(t, dir, p); code != 1 || !strings.Contains(stderr, "calls.json") {
				t.Fatalf("exit %d, stderr %q; want 1 naming calls.json", code, stderr)
			}
		})
	}
}

// Whatever did not run is an error, though no cell differs.
func TestCallsThatDidNotRun(t *testing.T) {
	last := func(in *Inputs) *calltrace.Group { return &in.Calls.Groups[1] } // plain
	for name, tc := range map[string]struct {
		edit func(in *Inputs)
		n    int // problems
		want string
	}{
		"every cell n/a": {func(in *Inputs) {
			for _, g := range in.Calls.Groups {
				for _, s := range g.Scenarios {
					for a := range s.Cells {
						s.Cells[a] = calltrace.Cell{Status: calltrace.NA}
					}
				}
			}
		}, 126, "nothing was compared"},
		"one scenario and no run": {func(in *Inputs) {
			in.Calls.Groups = in.Calls.Groups[:1]
			in.Calls.Groups[0].Scenarios = in.Calls.Groups[0].Scenarios[:1]
			in.Calls.Runs = nil
		}, 10, "no greeting, no single_turn"},
		"every kit run failed": {func(in *Inputs) {
			for i := range in.Calls.Runs {
				run := &in.Calls.Runs[i]
				run.Exit, run.Passed, run.Failed, run.Skipped = 1, 0, 17, 0
			}
		}, 8, "0 passed, 17 failed, 0 skipped, exit 1, want 17 passed"},
		"a reference run with another exit code": {func(in *Inputs) { in.Calls.Runs[0].Exit = 1 }, 1, "exit 1, want 17 passed"},
		"a reference run that skipped one": {func(in *Inputs) {
			in.Calls.Runs[0].Passed, in.Calls.Runs[0].Skipped = 16, 1
		}, 1, "1 skipped"},
		"a plain run that says all passed": {func(in *Inputs) { in.Calls.Runs[7].Exit = 0 }, 1, "exit 0, want 3 passed"},
		"a plain run where two failed": {func(in *Inputs) {
			in.Calls.Runs[7].Passed, in.Calls.Runs[7].Failed = 2, 2
		}, 1, "2 failed"},
		"a run missing":             {func(in *Inputs) { in.Calls.Runs = in.Calls.Runs[1:] }, 1, "no run of it"},
		"a run twice":               {func(in *Inputs) { in.Calls.Runs = append(in.Calls.Runs, in.Calls.Runs[0]) }, 1, "two runs"},
		"a run of another language": {func(in *Inputs) { in.Calls.Runs[1].Brain = "node" }, 2, "no such run"},
		"no group":                  {func(in *Inputs) { in.Calls.Groups = nil }, 2, "has no result"},
		"a group twice":             {func(in *Inputs) { in.Calls.Groups = append(in.Calls.Groups, in.Calls.Groups[0]) }, 1, "want one group"},
		"a group of another name":   {func(in *Inputs) { in.Calls.Groups[0].Name = "custom" }, 2, "want one group"},
		"no scenario":               {func(in *Inputs) { last(in).Scenarios = nil }, 1, "no (probe), no greeting"},
		"a scenario missing":        {func(in *Inputs) { last(in).Scenarios = last(in).Scenarios[:17] }, 1, "no app_message_never_speaks"},
		"a scenario twice":          {func(in *Inputs) { last(in).Scenarios = append(last(in).Scenarios, last(in).Scenarios[1]) }, 1, "greeting twice"},
		"an invented scenario":      {func(in *Inputs) { last(in).Scenarios[1].Name = "hello" }, 5, "unknown hello"},
		"another order": {func(in *Inputs) {
			s := last(in).Scenarios
			s[1], s[2] = s[2], s[1]
		}, 1, "the order is"},
		"one cell n/a": {func(in *Inputs) {
			last(in).Scenarios[1].Cells["verdict"] = calltrace.Cell{Status: calltrace.NA}
		}, 1, "nothing was compared"},
		"a cell of a scenario that was skipped": {func(in *Inputs) {
			last(in).Scenarios[5].Cells["brain frames, Go kit"] = calltrace.Cell{Status: calltrace.Same}
		}, 1, "nothing to compare"},
		"no cell":                   {func(in *Inputs) { delete(last(in).Scenarios[1].Cells, "verdict") }, 1, "no cell for verdict"},
		"an aspect less":            {func(in *Inputs) { in.Calls.Aspects = in.Calls.Aspects[:4] }, 1, "calls.json compares"},
		"no repeat":                 {func(in *Inputs) { in.Calls.Repeats = 0 }, 1, "0 times"},
		"two repeats, not compared": {func(in *Inputs) { in.Calls.Repeats = 2 }, 1, "same across repeats"},
		"no catalog in Python": {func(in *Inputs) {
			in.Python.Items = sortItems(append(in.Python.Items[1:], SurfaceItem{ID: catalogID, Kind: "constant"}))
		}, 1, "the scenarios are not known"},
	} {
		t.Run(name, func(t *testing.T) {
			in := loadClean(t)
			tc.edit(in)
			r := analyze(in)
			if len(r.Problems) != tc.n || !strings.Contains(problemsText(r), tc.want) {
				t.Fatalf("want %d problems and %q, got %d:\n%s", tc.n, tc.want, len(r.Problems), problemsText(r))
			}
		})
	}
}

// ownKitPending makes in what a language has whose own kit is not written: the
// mark, and only the runs and the aspects of Python's kit.
func ownKitPending(in *Inputs) {
	in.Overlay.Layers = map[string]PendingLayer{"calls": {Phase: 3, Part: partOwnKit, Reason: "the kit arrives in phase 3"}}
	in.Calls.Aspects = in.Calls.Aspects[:2]
	in.Calls.Runs = slices.DeleteFunc(in.Calls.Runs, func(r calltrace.RunSummary) bool { return r.Kit != "python" })
	for _, g := range in.Calls.Groups {
		for _, s := range g.Scenarios {
			for a := range s.Cells {
				if !slices.Contains(in.Calls.Aspects, a) {
					delete(s.Cells, a)
				}
			}
		}
	}
}

// Half of layer 7 may be pending: the runs with the language's own kit. The
// other half is held to everything, and the report names what is missing.
func TestCallsWithoutTheOwnKit(t *testing.T) {
	in := loadClean(t)
	ownKitPending(in)
	r := analyze(in)
	if !r.OK() {
		t.Fatalf("problems:\n%s", problemsText(r))
	}
	var md strings.Builder
	writeMarkdown(&md, r)
	for _, want := range []string{
		"| 7 calls, only own_kit | 3 | the kit arrives in phase 3 |",
		"The runs with Go's own kit (own_kit) are not made yet: pending, phase 3",
		"| Scenario (plain brains) | verdict | brain frames, Python kit |",
	} {
		if !strings.Contains(md.String(), want) {
			t.Errorf("report lacks %q:\n%s", want, md.String())
		}
	}

	for name, tc := range map[string]struct {
		edit func(in *Inputs)
		n    int
		want string
	}{
		"the file absent":   {func(in *Inputs) { in.Calls = nil }, 1, "calls.json is absent"},
		"a brain not run":   {func(in *Inputs) { in.Calls.Runs = in.Calls.Runs[1:] }, 1, "no run of it"},
		"a run that failed": {func(in *Inputs) { in.Calls.Runs[1].Passed = 16 }, 1, "16 passed"},
		"a cell that differs": {func(in *Inputs) {
			in.Calls.Groups[0].Scenarios[3].Cells["verdict"] = calltrace.Cell{Status: calltrace.Differs}
		}, 1, ClassCallDiffers},
		"a cell not compared": {func(in *Inputs) {
			in.Calls.Groups[0].Scenarios[3].Cells["verdict"] = calltrace.Cell{Status: calltrace.NA}
		}, 1, "nothing was compared"},
		"a run of the pending kit": {func(in *Inputs) {
			in.Calls.Runs = append(in.Calls.Runs, calltrace.RunSummary{Group: "plain", Kit: "go", Brain: "go"})
		}, 1, "no such run is made while the overlay marks own_kit pending"},
		"all aspects": {func(in *Inputs) { in.Calls.Aspects = append(in.Calls.Aspects, "brain frames, Go kit") }, 37, "calls.json compares"},
		"another part": {func(in *Inputs) {
			in.Overlay.Layers["calls"] = PendingLayer{Phase: 3, Part: "other", Reason: "no such part here"}
		}, 6, `calls has no part "other"`},
		"a part of another layer": {func(in *Inputs) {
			in.Overlay.Layers["wire"] = PendingLayer{Phase: 3, Part: partOwnKit, Reason: "no such part here"}
		}, 1, `wire has no part "own_kit"`},
	} {
		t.Run(name, func(t *testing.T) {
			in := loadClean(t)
			ownKitPending(in)
			tc.edit(in)
			r := analyze(in)
			if len(r.Problems) != tc.n || !strings.Contains(problemsText(r), tc.want) {
				t.Fatalf("want %d problems and %q, got %d:\n%s", tc.n, tc.want, len(r.Problems), problemsText(r))
			}
		})
	}

	// The mark alone changes nothing for a language that has run its kit.
	in = loadClean(t)
	in.Overlay.Layers = map[string]PendingLayer{"calls": {Phase: 3, Part: partOwnKit, Reason: "the kit arrives in phase 3"}}
	if r := analyze(in); r.OK() || !strings.Contains(problemsText(r), "no such run is made while") {
		t.Fatalf("a stale mark is no error:\n%s", problemsText(r))
	}
}

// Go's published kit drives the brains of every other language too, also while
// that language's own kit is pending.
func TestGosKitRunsForEveryLanguage(t *testing.T) {
	names := func(kits []language) string {
		var out []string
		for _, k := range kits {
			out = append(out, k.ID)
		}
		return strings.Join(out, " ")
	}
	for _, tc := range []struct {
		lang    string
		pending bool
		want    string
	}{{"go", false, "python go"}, {"go", true, "python"}, {"node", true, "python go"}, {"node", false, "python go node"}} {
		in := loadClean(t)
		in.Lang = languages[tc.lang]
		if tc.pending {
			in.Overlay.Layers = map[string]PendingLayer{"calls": {Phase: 3, Part: partOwnKit, Reason: "phase 3"}}
		}
		if got := names(kitsOf(in)); got != tc.want {
			t.Errorf("%s, pending %v: kits %q, want %q", tc.lang, tc.pending, got, tc.want)
		}
	}

	in := nodeInputs(t)
	in.Calls.Runs = slices.DeleteFunc(in.Calls.Runs, func(r calltrace.RunSummary) bool { return r.Kit == "go" && r.Brain == "node" })
	if r := analyze(in); len(r.Problems) != 2 || !strings.Contains(problemsText(r), "go kit + node brain: calls.json has no run of it") {
		t.Fatalf("Go's kit never drove Node's brain, and the judge says:\n%s", problemsText(r))
	}
}

// A file that no layer reads is an error: its name is wrong.
func TestFilesNothingReads(t *testing.T) {
	for _, tc := range []struct{ folder, name string }{
		{"pins", "frame/overlap.json"}, {"pins", "overlap.json"}, {"pins", "frames/overlap.jsn"}, {"pins", "frames/old/overlap.json"},
		{"pins", "schemas/x.json"}, {"results", "frames2.json"}, {"results", "Wire.json"}, {"results", "old/wire.json"}, {"python", "wire.json"},
	} {
		dir, p := copyClean(t)
		at := filepath.Join(dir, tc.folder, filepath.FromSlash(tc.name))
		if err := os.MkdirAll(filepath.Dir(at), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(at, []byte("{}"), 0o644); err != nil {
			t.Fatal(err)
		}
		if code, _, stderr := runPaths(t, dir, p); code != 1 || !strings.Contains(stderr, filepath.Dir(tc.name)) && !strings.Contains(stderr, tc.name) {
			t.Errorf("%s/%s: exit %d, %q", tc.folder, tc.name, code, stderr)
		}
	}
}

// Layer 6 has no rule yet: the report says so, a mark is allowed, and
// results would be an error rather than silently unread.
func TestSchemasLayer(t *testing.T) {
	dir, p := copyClean(t)
	code, md, _ := runPaths(t, dir, p)
	if code != 0 || !strings.Contains(md, "Not judged for any language") {
		t.Fatalf("exit %d:\n%s", code, md)
	}
	os.WriteFile(p.result("schemas"), []byte("{}"), 0o644)
	if code, md, _ = runPaths(t, dir, p); code != 1 || !strings.Contains(md, ClassLayerUndefined) {
		t.Fatalf("with schemas.json: exit %d:\n%s", code, md)
	}
}
