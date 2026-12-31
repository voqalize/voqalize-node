package main

import (
	"fmt"
	"strings"

	"github.com/voqalize/voqalize-node/parity/judge/internal/schemas"
)

// Layer 6 error classes.
const (
	ClassSchemaDiffers    = "tool schema differs"
	ClassSchemaMissing    = "missing tool schema"
	ClassSchemaStale      = "stale tool schema"
	ClassSchemaSource     = "tool schema source"
	ClassSchemaSameExempt = "tool schema accepted but same"
	ClassSchemaPinDiffers = "tool schema differs from its pin"
	ClassSchemaPinMissing = "tool schema accepted without pin"
	ClassSchemaPinStale   = "stale tool schema pin"
)

// analyzeSchemas compares what the model APIs are told of each tool
// (CONTRACT.md, "Layer 6: tool schemas"). Python's results are the cases:
// nothing else says which there are. The language is "same" in meaning, or
// differs exactly as its pin where the overlay accepts it, or it is an error.
func analyzeSchemas(in *Inputs, r *Result, add addFunc) {
	lang := in.Lang.Name
	verdict := map[string]string{}
	r.Verdicts["schemas"] = verdict
	r.SchemaPythonRun = in.SchemasPython != nil
	checkPython(in, LayerSchemas, r.SchemaPythonRun, ClassSchemaMissing, add)
	r.SchemaTargetRun = checkRun(in, LayerSchemas, in.SchemasTarget != nil, ClassSchemaMissing, add)
	if r.SchemaTargetRun {
		checkSource(in, LayerSchemas, ClassSchemaSource, in.SchemasTarget.Source, add)
	}
	r.SchemaCounts = map[string]int{}
	if !r.SchemaPythonRun {
		return
	}
	if in.Python != nil && in.SchemasPython.Source != in.Python.Source {
		add(LayerSchemas, ClassSchemaSource, "", "Python's schemas.json is from %q, python.json from %q", in.SchemasPython.Source, in.Python.Source)
	}
	python := map[string]schemas.Case{}
	for _, c := range in.SchemasPython.Cases {
		if _, dup := python[c.Name]; dup {
			add(LayerSchemas, ClassSchemaStale, c.Name, "Python has two results for it")
		}
		python[c.Name] = c
	}
	if len(python) == 0 {
		add(LayerSchemas, ClassSchemaMissing, "", "Python's schemas.json has no case")
	}
	for _, name := range sortedKeys(in.Overlay.Schemas) {
		switch {
		case !hasKey(python, name):
			add(LayerSchemas, ClassStaleOverlay, name, "names no case in Python's schemas.json")
		case !reasonOK(in.Overlay.Schemas[name].Reason):
			add(LayerSchemas, ClassOverlay, name, "an accepted difference needs a reason (%s)", reasonRule)
		}
	}
	for _, name := range sortedKeys(in.SchemasPins) {
		switch {
		case !hasKey(python, name):
			add(LayerSchemas, ClassSchemaPinStale, name, "pins/schemas/%s.json names no case: remove it", name)
		case !hasKey(in.Overlay.Schemas, name):
			add(LayerSchemas, ClassSchemaPinStale, name, "the overlay does not accept a difference here, so %s must match Python: remove pins/schemas/%s.json", lang, name)
		}
	}
	target := map[string]schemas.Case{}
	if r.SchemaTargetRun {
		for _, c := range in.SchemasTarget.Cases {
			switch _, dup := target[c.Name]; {
			case !hasKey(python, c.Name):
				add(LayerSchemas, ClassSchemaStale, c.Name, "%s's result names no case in Python's schemas.json", lang)
			case dup:
				add(LayerSchemas, ClassSchemaStale, c.Name, "%s has two results for it", lang)
			default:
				target[c.Name] = c
			}
		}
	}

	for _, name := range sortedKeys(python) {
		status := CaseMissing
		got, ok := target[name]
		switch {
		case !r.SchemaTargetRun:
			if _, pending := in.Overlay.pending(LayerSchemas); pending {
				status = CasePending
			}
		case !ok:
			add(LayerSchemas, ClassSchemaMissing, name, "%s's schemas.json has no result for it", lang)
		case runnerTrouble(got) != "":
			status = CaseDiffers
			add(LayerSchemas, ClassRunner, name, "%s", oneLine(runnerTrouble(got)))
		default:
			status = judgeSchema(in, r, name, schemas.Compare(python[name], got), got, add)
		}
		verdict[name] = status
		r.SchemaCounts[status]++
	}
}

// judgeSchema is the verdict on one result, given how it differs from Python's.
func judgeSchema(in *Inputs, r *Result, name string, diffs []string, got schemas.Case, add addFunc) string {
	lang := in.Lang.Name
	accepted, isAccepted := in.Overlay.Schemas[name]
	pin, pinned := in.SchemasPins[name]
	switch {
	case len(diffs) == 0:
		if isAccepted {
			add(LayerSchemas, ClassSchemaSameExempt, name, "%s now matches Python: remove its schemas entry from the overlay (%s)", lang, accepted.Reason)
		}
		return CaseSame
	case !isAccepted:
		add(LayerSchemas, ClassSchemaDiffers, name, "%s", oneLine(strings.Join(diffs, "; ")))
		return CaseDiffers
	case !pinned:
		add(LayerSchemas, ClassSchemaPinMissing, name, "no pinned %s result (pins/schemas/%s.json): read the difference, then pin it", lang, name)
		return CaseDiffers
	}
	if d := schemas.Compare(pin, got); len(d) > 0 {
		add(LayerSchemas, ClassSchemaPinDiffers, name, "%s no longer does what the accepted difference pinned: %s", lang, oneLine(strings.Join(d, "; ")))
		return CaseDiffers
	}
	r.SchemaNotes = append(r.SchemaNotes, fmt.Sprintf("`%s`: %s. %s", name, accepted.Reason, oneLine(strings.Join(diffs, "; "))))
	return CaseExempt
}

func schemasSection(r *Result) section {
	sec := section{title: "Layer 6: tool schemas", list: problemLines(r, LayerSchemas), notesTitle: "Accepted by the overlay", notes: r.SchemaNotes}
	total := 0
	for _, n := range r.SchemaCounts {
		total += n
	}
	if r.SchemaPythonRun {
		sec.lines = append(sec.lines, fmt.Sprintf("Python (the reference) declares %d tools to each API.", total))
	} else {
		sec.lines = append(sec.lines, "Python: no results (make generate writes schemas.json).")
	}
	if _, pending := r.Pending[LayerSchemas]; pending {
		sec.lines = append(sec.lines, pendingLine(r, LayerSchemas))
	} else if !r.SchemaTargetRun {
		sec.lines = append(sec.lines, r.Lang.Name+": no results.")
	}
	counts := &table{head: []string{r.Lang.Name + " result", "Cases"}}
	for _, s := range caseOrder {
		if n := r.SchemaCounts[s]; n > 0 || s == CaseSame || s == CaseDiffers {
			counts.add(s, fmt.Sprint(n))
		}
	}
	counts.add("total", fmt.Sprint(total))
	sec.tables = []*table{counts}
	return sec
}
