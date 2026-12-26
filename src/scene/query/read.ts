/**
 * Reads a question into a typed query with fixed sentence patterns.
 *
 * This is a small grammar, not language understanding. A sentence it does not
 * know is refused. Names stay names; resolving them, and asking about a missing
 * viewpoint, body width or measure, happens later. Numbers keep their words and
 * are read by the product's `readLength`.
 */
import type { locales, Referent, SceneQuery } from "./types.ts";

type Locale = (typeof locales)[number];
const JUDGEMENT = /\b(safe|safety|safely|accessib\w*|wheelchair\w*|evacuat\w*|egress|fire|complian\w*|comply|complies|legal\w*|code[- ]compliant|comfortabl\w*|load[- ]bearing|strong enough|stable|crowd\w*|s[ûu]r|s[ée]curit[ée]|accessibles?|conforme)\b/i;
const name = (raw: string): Referent => {
  const quoted = /^["“«]\s*(.+?)\s*["”»]$/.exec(raw.trim()), t = quoted ? quoted[1]! : raw.trim().replace(/^(?:the|a|an|le|la|les)\s+|^l['’]/i, "");
  return t.startsWith("#") ? { id: t.slice(1) } : { name: t };
};
const room = (raw: string) => ({ room: raw.trim().replace(/^(?:the\s+)?(?:room|salle)\s+/i, "") });
const AXIS: Readonly<Record<string, "width" | "depth" | "height">> = { wide: "width", width: "width", largeur: "width", deep: "depth", depth: "depth", profondeur: "depth", tall: "height", high: "height", height: "height", hauteur: "height" };
const DIRECTION: Readonly<Record<string, "left" | "right" | "front" | "behind" | "upstage" | "downstage" | "above" | "below">> = {
  "left of": "left", "to the left of": "left", "on the left of": "left", "right of": "right", "to the right of": "right", "on the right of": "right", "in front of": "front", behind: "behind",
  "upstage of": "upstage", "downstage of": "downstage", above: "above", below: "below", "under": "below", "à gauche de": "left", "à droite de": "right", "devant": "front", "derrière": "behind",
};
const VIEW: readonly [RegExp, "audience" | "performer" | "object"][] = [
  [/[,\s]*(?:as|when) (?:seen|viewed) (?:from|by) the audience$|[,\s]*(?:as the audience sees it|from the audience(?:'s side| side)?|vu(?:e)? du public|house left|house right)$/i, "audience"],
  [/[,\s]*(?:as the performer sees it|from the performer(?:'s side| side)?|vu(?:e)? par l['’]interprète)$/i, "performer"],
  [/[,\s]*(?:from (?:the object|its) own side|from its own point of view)$/i, "object"],
];
const BODY = /[,\s]+(?:for|with|pour) (?:a|an|un|une) (.+?)[- ]?(?:wide |across |de large )?(?:body|visitor|person|cart|trolley|crate|visiteur|chariot)(?: de (.+?) de large)?$/i;

export function readQuestion(raw: string, locale: Locale): SceneQuery | null {
  let t = raw.normalize("NFC").replace(/[\u200e\u200f\u061c]/g, "").replace(/\s+/g, " ").trim().replace(/\s*[?.!]+$/, "");
  // A cue fires; that is not a question about fire.
  const cueTime = /^when does (?:cue )?(.+?) (?:fire|start|go)$/i.exec(t);
  if (cueTime) return { kind: "cue", of: name(cueTime[1]!) };
  const judged = JUDGEMENT.exec(t);
  if (judged) return { kind: "judgement", topic: judged[0].toLowerCase() };
  let m: RegExpExecArray | null;
  const is = (re: RegExp) => (m = re.exec(t)) !== null;
  const g = (i: number) => m![i]!;

  const b = BODY.exec(t), width = b && (b[2] ?? b[1]!);
  const body = width && /[\d٠-٩]/.test(width) ? { diameter: { text: width.trim(), locale }, margin: null } : null;
  const way = b ? t.slice(0, b.index) : t, passage = (from: string, to: string, through?: string): SceneQuery => ({ kind: "passage", from: room(from), to: room(to), through: through?.trim().replace(/^(?:the )?(?:opening|doorway|door) /i, "") ?? null, body });
  if ((m = /^(?:why (?:is|are)|what (?:is )?block(?:s|ing)|is) (?:the )?(?:doorways?|doors?|openings?|way|route|path)(?: (?:between|from)) (.+?) (?:and|to) (.+?)(?: blocked| obstructed)?$/i.exec(way))) return passage(g(1), g(2));
  if ((m = /^(?:can (?:you|visitors|people|anyone|someone|it) (?:get|go|walk|pass)|is there a way|peut-on (?:aller|passer)) (?:from|de) (.+?) (?:to|à|en) (.+?)(?: (?:through|via|par) (.+))?$/i.exec(way))) return passage(g(1), g(2), m[3]);
  if ((m = /^why can(?:'t|not) (?:you|visitors|people|anyone) (?:get|go|walk|pass) from (.+?) to (.+?)(?: (?:through|via) (.+))?$/i.exec(way))) return passage(g(1), g(2), m[3]);

  if (is(/^(?:which|what) cues? (?:are affected|change|are touched)(?: (?:if|when))?(?: (?:i|we) (?:move|change|remove)| by)? (.+?)(?: moves| changes)?$/i) || is(/^what does moving (.+) do to the cues$/i) || is(/^quels? (?:effets|cues|tops) (?:dépendent|sont touchés) (?:de|par) (.+)$/i)) return { kind: "affected-cues", by: name(g(1)) };
  if (is(/^(?:what (?:has )?changed|what is different|compare|which objects changed)(?: this)?(?: (?:since|from|with|between this and)) (?:take )?(.+)$/i) || is(/^qu['’]est-ce qui a changé depuis (?:la prise )?(.+)$/i)) return { kind: "compare", from: g(1).trim() };
  if (is(/^(?:which|what) (?:deliverables|exports|publications|files|packages) (?:need|must be|are) (?:rechecking|to be rechecked|rechecked|checking again|out of date|stale)$/i) || is(/^what (?:do i|should we) (?:need to )?recheck$/i)) return { kind: "deliverables" };
  if (is(/^(?:is|was) (?:take )?(.+?) approved$/i) || is(/^who approved (?:take )?(.+)$/i) || is(/^what is the approval (?:state|status) of (?:take )?(.+)$/i)) return { kind: "approval", take: name(g(1)) };
  if (is(/^(?:what|which) (?:evidence|references|records?) (?:conflicts?|disagrees?|contradicts?)(?: each other)?$/i) || is(/^are there (?:any )?(?:conflicts|contradictions)$/i)) return { kind: "conflicts" };
  if (is(/^(?:which|what) (?:rules|requirements|constraints) (?:apply to|constrain|are on|affect) (.+)$/i)) return { kind: "constraints", about: name(g(1)) };
  if (is(/^(?:are|which) (?:all )?(?:the )?(?:rules|requirements|constraints) (?:are )?(?:met|broken|satisfied|violated)$/i)) return { kind: "constraints", about: null };
  if (is(/^how (wide|deep|tall|high) is (.+)$/i)) return { kind: "dimension", axis: AXIS[g(1).toLowerCase()]!, of: name(g(2)) };
  if (is(/^(?:what is|what's|give me) the (width|depth|height) of (.+)$/i) || is(/^quelle est la (largeur|profondeur|hauteur) (?:de la|de l['’]|du|de) ?(.+)$/i)) return { kind: "dimension", axis: AXIS[g(1).toLowerCase()]!, of: name(g(2)) };
  if (is(/^(?:what is the )?(clear gap|gap|free space|clear space) (?:is there )?between (.+?) and (.+)$/i)) return { kind: "distance", between: [name(g(2)), name(g(3))], measure: "clear-gap" };
  if (is(/^(?:how far (?:apart )?are|what is the (?:centre )?distance between) (.+?) and (.+?)(,? centre to centre)?$/i)) return { kind: "distance", between: [name(g(1)), name(g(2))], measure: m![3] || /centre distance/i.test(t) ? "centres" : null };
  if (is(/^how far is (.+?) from (.+?)(,? centre to centre)?$/i)) return { kind: "distance", between: [name(g(1)), name(g(2))], measure: m![3] ? "centres" : null };
  const spot = /^(?:what is|what's) the (?:state|level|value) of (.+?) at (\d+(?:\.\d+)?) ?(?:s|sec|seconds?)$/i;
  if (is(spot)) return { kind: "cue-state", of: name(g(1)), seconds: Number(g(2)) };
  if (is(/^what does (?:cue )(.+?) (?:do|change)$/i)) return { kind: "cue", of: name(g(1)) };
  if (is(/^(?:what is|what's) (?:the )?(?:parent|children) of (.+)$/i) || is(/^what (?:does (.+) belong to|is (.+) (?:part|a child) of)$/i)) return { kind: "hierarchy", of: name(m![1] ?? m![2]!) };
  if (is(/^(?:what|which) (?:material|colou?r|surface|finish) (?:is|does) (.+?)(?: (?:have|use))?$/i) || is(/^what is (.+) made of$/i)) return { kind: "surface", of: name(g(1)) };
  if (is(/^(?:how bright is|what is the (?:light level|illuminance) (?:on|at)) (.+)$/i)) return { kind: "lighting", of: name(g(1)), ask: "level" };
  if (is(/^(?:which|what) (?:lights?|fixtures?|lamps?) (?:point(?:s)? at|light(?:s)?|reach(?:es)?|(?:is|are) aimed at) (.+)$/i)) return { kind: "lighting", of: name(g(1)), ask: "lit-by" };
  if (is(/^where (?:does|is) (.+?) (?:point|aimed|focus(?:ed)?)$/i)) return { kind: "lighting", of: name(g(1)), ask: "aim" };
  if (is(/^what (?:hangs (?:on|from)|is (?:mounted|hung) on) (.+)$/i)) return { kind: "hierarchy", of: name(g(1)) };
  if (is(/^is (.+) in (?:the )?frame (?:of|for|in) (.+)$/i)) return { kind: "camera", of: name(g(2)), subject: name(g(1)) };
  if (is(/^what (?:does (.+) see|is the (?:field of view|lens|framing) of (.+))$/i)) return { kind: "camera", of: name(m![1] ?? m![2]!), subject: null };
  if (is(/^(?:which|what) (?:file|asset|model) (?:is|does) (.+?)(?: (?:use|refer to|have))?$/i)) return { kind: "asset", of: name(g(1)) };
  if (is(/^where is (.+?) (?:relative to|measured from|from) (.+?)(?:,? (?:along|in) (its own|the world|the scene(?:'s)?) axes)?$/i)) return { kind: "in-frame", of: name(g(1)), frame: { relativeTo: name(g(2)), axes: m![3] ? (/own/i.test(m![3]) ? "own" : "world") : null } };
  if (is(/^where is (.+?) in (?:z-up|z up) (metres|meters|m|millimetres|millimeters|mm)$/i)) return { kind: "in-frame", of: name(g(1)), frame: /^mm|^milli/i.test(g(2)) ? "z-up-mm" : "z-up-m" };
  if (is(/^(?:where is|where's|what is the position of|où est|où se trouve) (.+)$/i)) return { kind: "position", of: name(g(1)) };
  if (is(/^is (.+?) (?:on|to) the ([+-][xyz]) side of (.+)$/i)) return { kind: "relation", subject: name(g(1)), anchor: name(g(3)), direction: { world: g(2).toLowerCase() as "+x" }, viewpoint: null };

  if (is(/^can (?:you|visitors|people|the audience) see (.+)$/i) || is(/^is (.+) visible$/i)) return { kind: "visibility", target: name(g(1)), eye: null };

  let viewpoint: "audience" | "performer" | "object" | null = null;
  for (const [re, who] of VIEW) if (re.test(t)) { viewpoint = who; t = t.replace(re, ""); }
  const words = Object.keys(DIRECTION).sort((a, b) => b.length - a.length).join("|");
  if (is(new RegExp(`^(?:is|est-ce que) (.+?) (?:est )?(${words}) (.+)$`, "i"))) return { kind: "relation", subject: name(g(1)), direction: DIRECTION[g(2).toLowerCase()]!, anchor: name(g(3)), viewpoint };
  return null;
}
