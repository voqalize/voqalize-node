"""Write cues.json: what Python's cue parser does, for the unit tests of ours.

    .venv/bin/python -I python/cues.py [--seed N] [--times N]

The same on every run. Sections:
- sentences: [text, its sentences]
- runs: a parser, the chunks it was fed, and for each of them and for the flush [spoken text, cues, events];
  the text is null when it raised. The first runs are texts written by hand and texts of whole words. The
  others are wild: any piece after any other, cut anywhere, with callbacks that raise, that answer with odd
  offsets, or that feed or flush the parser they were called by.

An event is a log line or a call to one of the callbacks, with what it answered: the test answers the same.

With --seed and --times it writes other and more wild runs, for a longer comparison by hand: run the test on
them, then `make cues` again.
"""

import argparse
import json
import random
from collections.abc import Callable
from itertools import pairwise
from pathlib import Path

from loguru import logger

from voqalize.sdk.stage.cues import CueParser, RawCue, sentences

GENERATED = Path(__file__).resolve().parents[1] / "generated"

# ─── Texts ───────────────────────────────────────────────────────────────────

# fmt: off
WORDS = {
    "en": ["the", "rooms", "rates", "calendar", "open", "show", "you", "I'll", "I'm", "let", "me", "opening", "dates", "nights", "now", "here", "it", "is", "look", "at", "this", "one", "two", "three", "four", "five", "lovely", "view", "suite", "garden", "deluxe", "price", "$39.99", "pricing"],
    "es": ["el", "la", "las", "habitaciones", "calendario", "abro", "reviso", "voy", "a", "revisar", "estoy", "buscando", "déjame", "mostrarte", "tarifas", "fechas", "noches", "sí", "aquí", "está", "Música", "sección", "Ñuñoa", "EL", "CHALTÉN"],
    "hi": ["यह", "हमारा", "सबसे", "अच्छा", "कमरा", "है", "कीमत", "यहाँ", "हिंदी", "देखिए", "आपका", "स्वागत"],
    "ta": ["இது", "எங்கள்", "சிறந்த", "அறை", "விலை", "இங்கே", "தமிழ்", "கொ", "கௌ", "வணக்கம்"],
    "ja": ["ここが", "一番人気の", "お部屋です", "料金は", "こちら", "ガ", "が", "が", "ｶﾞ"],
    "th": ["ห้องพัก", "นี้", "ราคา", "ที่นี่", "สวัสดี"],
    "zh": ["这是", "我们", "最好的", "房间", "价格", "在这里"],
    "odd": ["ＲＯＯＭＳ", "ﬁle", "Straße", "İstanbul", "ǅemal", "ȩ́", "각",
            "ΣΑΣ", "\U0001F44D\U0001F3FD", "ཱི", "x y", "①", "ࢗ"],
}
ENDS = [".", "!", "?", "…", "।", "॥", "。", "！", "？", ",", ";", ":", ""]
SPACES = [" ", " ", " ", "  ", "\t", "\n", "\x1c", "\x1f", "\x85", " ", "　", " ", "\r\n"]
VERBS = ["page", "show", "faq", "pick", "go"]
CUES = [
    "{show: Rooms}", "{page: /}", "{faq}", "{pick: Size | Large|Blue }", "{Show: Suite}", "{ show :x }",
    "{show: Exámenes de Resonancia}", "{show: कमरे}", "{show: 客室}", "{go: அறை}", "{faq: Can I cancel?}",
    "{mood: happy}", "{wave}", '{"name": "x"}', "{show: a|b|c|d|e}", "{pick: a||b}", "{show: " + "x" * 81 + "}",
    "{show: " + "क" * 80 + "}", "{show: " + "क" * 81 + "}", "{s: x}", "{abcdefghijklm: x}", "{abcdefghijkl: x}",
    "{show:\nx}", "{show: x\ry}", "{show: {x}", "{{show: x}}", "{show 1}", "{}", "{ }", "}", "{show: Gone}",
    "{pick: Nope|x}", "{show:\x1cRooms\x1c}", "{　show　: Rooms}", "{show:  Rooms }",
    "{show: tab\there}", "{show: Rooms", "{sho", "{",
]
TEXTS = [
    "{page: /}{show: How Potion works} It takes three steps. {show: Train video AI} First, you train the AI on you.",
    "{pick: Size |  Large|Blue } Done, it's large and blue.",
    "Here. {faq} We go.",
    'Hello {mood: happy} there {"name": "x"} friend.',
    "Open { " + "word " * 55 + "and on.",
    "Ends with {sho",
    "Hola, ¿cómo estás?  Bien.\nSí. $39.99 total…",
    "{show: A}{faq: B} {show: C} One two three four.",
    "Here is the FAQ. {faq: Can I cancel anytime?}",
    "{show: Rooms} Every one of our rooms looks out across the bay to the mountains.",
    "{show: Rooms}  Every\n room   here.",
    "{show: Exámenes de Resonancia} Así se agenda tu exámen.",
    "{show: कमरे} यह हमारा सबसे अच्छा कमरा है। {show: कीमत} कीमत यहाँ है।",
    "{show: 客室}ここが一番人気のお部屋です。{show: 料金}料金はこちら。",
    "Plans start low. {show: Pricing plans} Thirty-nine dollars a month.",
    "Look here. {show: Rooms} The rooms.",
    "{page: /sales} Hi. Reps wake up dormant leads, too. Want pricing?",
    "Our rooms {faq: Q} are lovely to see now.",
    "{show: அறை} இது எங்கள் சிறந்த அறை. {go: விலை} விலை இங்கே உள்ளது. சரியா?",
    "{show: ห้องพัก}ห้องพักนี้ราคาดีมากที่สุดในเมือง {show: ราคา}ราคาที่นี่",
    "{show: 房间}这是我们最好的房间。价格在这里！{faq}好吗？",
    "{show: Gone} {show: Here} {pick: Nope|x} {faq: Q} One two three four. {pick: a|b} Then more words here.",
    "Wait…  {show: Rooms}\x1cthe\x1frooms\x85are　here. Next line. {faq}",
    "Price $39.99. {show: Price} It's 3.5 stars! Really?! {show: Stars}Yes.\r\nOK.",
    "{show: Rooms}",
    "",
    "   ",
    "{faq}{faq}{faq}",
    "Text with } a stray close and { an open that is closed}.",
    "{show: x} " + "verylongword" * 6 + " tail words here.",
    "Café {show: ﬁle} ＲＯＯＭＳ ǅemal İstanbul ΣΑΣ. {pick: ȩ́|각} done here now.",
    "{SHOW: Rooms} Mixed {Faq} case verbs here, really.",
    "Long sentence without an end and a cue {show: Mid} placed right in the middle of the many words",
]

# Beyond the above: emoji of one and several characters, marks on their own, long words, and pieces that
# end close to a limit.
WILD = [
    "\U0001f642", "\U0001f468\u200d\U0001f469\u200d\U0001f467", "\U0001f1ee\U0001f1f3", "\u0301", "\u093f", "\u200b", "\ufeff",
    "\U00020000", "a" * 11, "\u5ba2" * 11, "\u5ba2" * 12, "\uff71", "\uff65", "\u0eff", "\u0f00", "\u10a0", "\u109f", "\u3400", "\u4dc0",
    "x" * 47, "x" * 48, "word " * 9, "word " * 40, "\u0915" * 30, "\U0001f642" * 24, "{" * 3, "}" * 2, "{" + "y" * 100, "|", ":",
    "{show: " + "\U0001f642" * 80 + "}", "{show: " + "\U0001f642" * 81 + "}", "{ " + "\U0001f642" * 109, "z" * 109, "{ " + "z" * 218,
    "{wave: \U0001f642 'a' \"b\"}", "{show: a|b|c|d}", "{SHOW}", "{\u0130t: x}", "{\u017fhow: x}", "{show:}", "{show: |}", "{show\u00a0}",
    "{faq", "{pick: a", "| b}", "show: x}", "\x0b", "\x0c", "\x1d", "\x1e", "\u1680", "\u2028", "\u180e", "\r", "...", "?!", ". ", "\u3002",
]
# fmt: on


def random_text(rng: random.Random) -> str:
    langs = list(WORDS)
    lang = rng.choice(langs)
    out: list[str] = []
    for _ in range(rng.randint(3, 30)):
        r = rng.random()
        if r < 0.15:
            out.append(rng.choice(CUES))
        elif r < 0.2:
            lang = rng.choice(langs)
        else:
            out.append(rng.choice(WORDS[lang]))
        r = rng.random()
        if r < 0.15:
            out.append(rng.choice(ENDS))
        if lang in ("ja", "th", "zh") and rng.random() < 0.6:
            continue
        out.append(rng.choice(SPACES))
    return "".join(out)


def chunkings(rng: random.Random, text: str) -> list[list[str]]:
    out = [[text]]
    if len(text) > 1:
        out.append(list(text))
        out.append([text[i : i + 3] for i in range(0, len(text), 3)])
    for _ in range(3):
        cuts = (
            sorted(rng.sample(range(1, len(text)), min(len(text) - 1, rng.randint(1, 8))))
            if len(text) > 1
            else []
        )
        bounds = [0, *cuts, len(text)]
        out.append([text[a:b] for a, b in pairwise(bounds)])
    braces = [0]
    for i, c in enumerate(text):
        if c in "{}":
            braces += [i, i + 1]
    braces.append(len(text))
    parts = [text[a:b] for a, b in pairwise(braces) if b > a]
    if parts and parts != [text]:
        out.append(parts)
    # The empty chunk is a chunk too.
    out.append(["", *out[-1], ""])
    return out


def cuts(rng: random.Random, text: str, most: int) -> list[str]:
    bounds = sorted(rng.randint(0, len(text)) for _ in range(rng.randint(0, most)))
    return [text[a:b] for a, b in pairwise([0, *bounds, len(text)])]


def wild_text(rng: random.Random, most: int) -> str:
    pools = [WORDS[rng.choice(list(WORDS))], CUES, WILD, ENDS, SPACES]
    weights = [rng.choice([1, 4]), rng.choice([1, 3]), rng.choice([0, 1, 3]), 1, rng.choice([1, 4])]
    picked = rng.choices(pools, weights, k=rng.randint(1, most))
    return "".join(rng.choice(pool) for pool in picked)


# ─── Runs ────────────────────────────────────────────────────────────────────


class Boom(Exception):
    pass


def cue(c: RawCue) -> list:
    resolved = None if c.resolved is None else list(c.resolved)
    return [c.verb, list(c.args), c.at, c.before, c.unit, c.auto, resolved, c.sentence]


#: What a callback does: {"cues": [...]} for auto, {"cue": {"args", "resolved"} or null} for check, and for
#: all of them "feed": text or null for flush, and "raise".
Answer = dict
Answers = Callable[[str, list], Answer]


#: What happened since the last step ended.
events: list = []


def log(message: object) -> None:
    record = message.record  # type: ignore[attr-defined]
    events.append(["log", record["level"].name, record["message"]])


def run(chunks: list[str], unit: int, auto: bool, check: bool, answers: Answers) -> dict:
    def called(name: str, *given: object) -> Answer:
        answer = answers(name, list(given))
        events.append([name, *given, answer])
        if "feed" in answer:
            events.append(["again", *step(answer["feed"])])
        if "raise" in answer:
            raise Boom
        return answer

    def on_auto(sentence: str, index: int, placed: tuple) -> list | None:
        answer = called("auto", sentence, index, [[v, list(a)] for v, a in placed])
        return answer["cues"] and [tuple(c) for c in answer["cues"]]

    def on_check(raw: RawCue) -> RawCue | None:
        got = called("check", cue(raw))["cue"]
        if got is None:
            return None
        resolved = None if got["resolved"] is None else tuple(got["resolved"])
        return RawCue(raw.verb, tuple(got["args"]), "", 0, resolved=resolved)

    parser = CueParser(
        VERBS,
        on_auto if auto else None,
        unit=unit,
        on_unknown=lambda c: called("unknown", cue(c)) and None,
        check=on_check if check else None,
    )

    def step(chunk: str | None) -> list:
        try:
            text, got = parser.flush() if chunk is None else parser.feed(chunk)
        except (
            Boom,
            TypeError,
            ValueError,
        ):  # a TypeError for half an offset, a ValueError of list.remove
            return [None, []]
        return [text, [cue(c) for c in got]]

    steps = []
    for chunk in [*chunks, None]:
        steps.append([*step(chunk), events[:]])
        events.clear()
    return {"unit": unit, "auto": auto, "check": check, "chunks": chunks, "steps": steps}


# fmt: off
AUTO_RULES = [
    {"has": "rooms", "cues": [["show", ["Rooms"], None]]},
    {"has": "dormant", "cues": [["show", ["Re-engage dormant leads"], None]]},
    {"has": "two", "cues": [["pick", ["Two", "Words"], 7], ["wave", [], None]]},
    {"has": "कीमत", "cues": [["show", ["कीमत"], 4]]},
    {"has": "இது", "cues": [["go", ["அறை"], -3], ["faq", [], 10_000]]},
    {"has": "料金", "cues": [["show", ["料金"], 2]]},
    {"has": "Here", "cues": [["faq", ["Here", "there"], 1], ["page", ["/"], 0]]},
    {"has": "Price", "cues": [["show", ["Price"], 5]]},
]
# fmt: on


def by_rule(name: str, given: list) -> Answer:
    """What the callbacks of the first runs answer: always the same for the same sentence or cue."""
    if name == "unknown":
        return {}
    if name == "auto":
        rules = [rule for rule in AUTO_RULES if rule["has"] in given[0]]
        cues = [c if c[2] is not None else c[:2] for rule in rules for c in rule["cues"]]
        return {"cues": cues}
    verb, args = given[0][:2]
    if args and args[0] in ("Gone", "Nope"):
        return {"cue": None}
    if verb == "page":
        return {"cue": {"args": ["/".join(args)], "resolved": None}}
    resolved = {"show": args[::-1], "pick": []}.get(verb)
    return {"cue": {"args": args, "resolved": resolved}}


def at_random(rng: random.Random, trouble: float) -> Answers:
    def answers(name: str, given: list) -> Answer:
        answer: Answer = {}
        if rng.random() < trouble:
            # Python calls back without end when each call feeds a new unknown cue: it ends as soon as
            # a callback does not.
            answer["feed"] = None if rng.random() < 0.3 else wild_text(rng, 4)
        if rng.random() < trouble:
            answer["raise"] = True
        if name == "auto":
            cues: list = []
            for _ in range(rng.choice([0, 0, 1, 1, 2, 4])):
                args = [
                    rng.choice(["Rooms", "a b", "\U0001f642", ""]) for _ in range(rng.randint(0, 3))
                ]
                added: list = [rng.choice([*VERBS, *VERBS, "wave", "Show", "it's"]), args]
                size = len(given[0])
                where = [rng.randint(-2, size + 2), rng.randint(0, size), 0, size, 10**6, -(10**6)]
                if rng.random() < 0.7:
                    added.append(
                        rng.choice(where) if rng.random() < 0.97 else rng.choice([0.5, 2.5, -0.5])
                    )
                if len(added) == 3 and rng.random() < 0.03:
                    added.append(0)  # Python then reads no offset at all
                cues.append(added)
            answer["cues"] = cues or rng.choice([None, []])
        elif name == "check":
            args = given[0][1]
            resolved = rng.choice([None, args[::-1], [], ["\U0001f642", "x"]])
            answer["cue"] = rng.choice(
                [
                    None,
                    {"args": args, "resolved": resolved},
                    {"args": ["new"], "resolved": resolved},
                ]
            )
        return answer

    return answers


def main() -> None:
    options = argparse.ArgumentParser()
    options.add_argument("--seed", type=int, default=20261231)
    options.add_argument("--times", type=int, default=1)
    given = options.parse_args()

    logger.remove()
    logger.add(log, level="DEBUG")  # one for all: loguru takes 5 ms to add one
    rng = random.Random(20261214)
    texts = TEXTS + [random_text(rng) for _ in range(90)]
    runs = [
        run(chunks, unit, auto, check, by_rule)
        for text in texts
        for unit, (auto, check) in enumerate([(False, False), (True, False), (True, True)])
        for chunks in chunkings(rng, text)
    ]
    rng = random.Random(given.seed)
    for _ in range(3000 * given.times):
        text = wild_text(rng, 30)
        trouble = rng.choice([0, 0, 0.25])
        auto = rng.random() < 0.7
        chunks = list(text) if rng.random() < 0.1 else cuts(rng, text, rng.choice([3, 12, 40]))
        runs.append(
            run(chunks, rng.randint(0, 2), auto, rng.random() < 0.6, at_random(rng, trouble))
        )
        texts.append(text)
    texts += [
        "a.\x1cb",
        "x\u3002y",
        "Wait\u2026 what?! Yes.\n\nNo",
        "1.5 and 2. And",
        "\u0939\u093e\u0901\u0964 \u0928\u0939\u0940\u0902\u0965 \u0920",
    ]
    data = {"verbs": VERBS, "sentences": [[text, sentences(text)] for text in texts], "runs": runs}
    out = json.dumps(data, ensure_ascii=False, separators=(",", ":"))
    (GENERATED / "cues.json").write_text(out + "\n", encoding="utf-8")
    print(f"cues.json: {len(runs)} runs, {len(texts)} texts for sentences")


if __name__ == "__main__":
    main()
