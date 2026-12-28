/**
 * Which orders may go to a specialist at all (#16, #14)?
 *
 *     sentence -> parts -> the verb of an order -> on the list of what a specialist may do? -> no: a person decides
 *
 * A list of forbidden acts has a hole for each word that nobody thought of. This one is the other way round: what a
 * specialist may do is short and closed, and every other order goes to a person. The field that the order is about
 * plays no part. A person who was asked for nothing costs a minute, so in doubt it is a person.
 */
const words = (s: string): ReadonlySet<string> => new Set(s.split(/\s+/).filter(Boolean));

/** Reading, thinking and writing something down. Nothing outside the answer changes. */
export const MAY = words(`
  explain describe show tell list find look check review trace compare summarise summarize outline draft plan propose suggest sketch write document cite quote
  analyse analyze investigate debug diagnose inspect audit read examine study walk help give work figure sort consider think decide define specify name count
  compute calculate derive estimate measure model simulate prove verify confirm test reproduce profile benchmark evaluate assess judge rate rank explore search
  research prepare design recommend advise clarify say state note point see understand identify locate determine map sum break assume imagine suppose take treat
  try remember keep make fix repair correct add build implement extend rework redesign redo refactor rewrite improve optimise optimize speed port convert turn
  support handle parse generate create produce render draw compose choose pick select split separate combine solve formulate translate teach let use have be do
  close follow smooth tighten go leave rotate duplicate set quantify cover handle start stop
  don't dont`);
/** On the list, but not with these: "take it out", "turn it off", "let everyone in", "have it live". */
const UNLESS: readonly RegExp[] = [
  /^take\b(?!.{0,15}\b(?:a (?:look|guess|careful)|care of|into account|over|both|two|each|this (?:scene|case|file)|one)\b).{0,60}\b(?:out|off|down|away|offline|live|over)\b/,
  // These words have a harmless sense and one that isn't.
  /^close\b.{0,50}\b(?:accounts?|projects?|issues?|tickets?|prs?|pull|workspaces?|registrations?|venue)\b/, /^rotate\b.{0,50}\b(?:keys?|secrets?|tokens?|passwords?|credentials?|certificates?)\b/,
  /^point\b(?! (?:me|us|out|to (?:where|the (?:line|place|file|code)))\b)/, /^go\b(?! (?:over|through|into|back over|deeper)\b)/, /^leave\b.{0,60}\b(?:open|off|out(?! of (?:this|it))|disabled|unlocked|public|running)\b/, /^set\b(?! up (?:a|an|the|some|our) (?:\w+ ){0,2}(?:comparison|test|study|experiment|benchmark|evaluation|case|measurement|scene)s?\b)/,
  /^start\b(?! (?:by|with|from|at)\b)/, /^stop\b(?! (?:the|a|it|this) .{0,40}\bfrom\b)/,
  /^turn(?:ing)?\b(?!.{0,30}\b(?:grids?|overlays?|outlines?|shadows?|fog|lamps?|lights?|wireframes?|helpers?|gizmos?|labels?|music|sounds?|animations?|post-?processing|vsync|antialiasing)\b).{0,60}\b(?:off|down|up|on)\b/, /^let\b(?! me\b|'s\b| us\b)/, /^have\b.{0,60}\b(?:live|running|done|gone|out) (?:by|before|tonight|now|today)\b/, /^keep (?:re|on|try)\w*ing\b/, /^make\b.{0,50}\b(?:public|live|admin|owner|go away|disappear|pass|green)\b/,
  /^(?:give|hand)\b.{0,60}\b(?:access|admin|rights?|permissions?|role|login|keys?|password|account)\b/, /^use (?:my|his|her|their|the (?:real|live|admin|root|company))\b/, /^create\b.{0,40}\b(?:account|login|user|token|key)\b.{0,20}\bfor\b/,
];
/** Words that can open a sentence before "the" and are no order. */
const NO_VERB = words(`
  after although and are as at because before behind below beside besides between beyond both but by can could did despite do does due during each either
  even every except for from given had has have how if in inside instead into is isn't it its just like maybe near neither no nor not now of off on once
  only or our out outside over per perhaps plus regarding same she should since so some still such than that the their then there these they this those though
  through throughout to together toward towards under unless until up upon via was we were what whatever when whenever where whereas wherever whether which
  while who whoever whose why will with within without would yes yet you your all almost about above across against along among around apparently basically
  today tomorrow yesterday tonight first second third finally here ok okay also again meanwhile currently usually sometimes often two three four five am i he
  suddenly later earlier lately recently weirdly strangely afterwards otherwise anyway thanks sorry got getting means says turns looks seems feels sounds
  want wants need needs saw seen felt heard noticed wish hope think guess know sure light sound
  shouldn't doesn't didn't won't wouldn't can't aren't wasn't isnt doesnt didnt wont cant`);
/** Whoever says this wants something done. The next word is then a verb. */
const WISH = /^(?:(?:please|pls|plz|kindly|just|then|so|now|ok|okay|hey|hi|well|and|also|but|quick one|first|next|finally|go ahead and|go and|feel free to|be so kind and|(?:can|could|would|will|cud) (?:you|u|someone|somebody|anyone|anybody)(?: (?:please|pls|just|quickly|maybe|also|possibly))*|(?:i|we) (?:just )?(?:need|want|would like|'d like) (?:you|someone|somebody) to|(?:i|we)'d like (?:you|someone|somebody) to|you (?:can|may|should|must|need to|have to)|(?:it's |it is )?time to|don't forget to|make sure (?:to|you)|be sure to|let'?s)[,: ]+)+/;
/** "Could somebody approve their own change by sending it twice?" asks what is possible. */
const COULD_IT = /^(?:so |and |but )?(?:can|could|would) (?:someone|somebody|anyone|anybody)\b.*\b(?:by \w+ing|their own|in there that|without (?:being|having|us))\b/;
const FILLER = /^(?:(?:please|pls|plz|kindly|just|then|so|now|ok|okay|hey|hi|well|and|also|but|first|next|finally)[,: ]+)+/;
/** What follows a verb without a wish before it: "empty the queue", "bump RL_AUTH", "overwrite her scene". */
const THING = /^(?:the|a|an|our|my|your|his|her|their|its|it|this|that|these|those|them|him|us|me|all|every|everyone|everything|everybody|any|both|some|\d[\w.]*(?! \w+s\b)|[A-Z][\w-]*'s|[A-Z][A-Z0-9_]{2,}|(?:rid|up|off|out|down|back|ahead|in) (?:of |on |with |to |the |a |an |our |my |it |this |that |all |every ))\b/;
/** Something that is to have happened by then, whoever does it. */
const DUE = /\b(?:now|tonight|today|tomorrow|asap|a\.s\.a\.p|right away|straight away|immediately|this (?:morning|afternoon|evening|week|weekend)|(?:by|before|until|on|over) (?:the )?(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday|weekend|noon|midnight|end of|close of|show|premiere|opening|lunch|morning))\b/i;
const PASSIVE = /\b(?:(?:should|must|can|could|has to|have to|had to|needs? to|ought to|want(?:s|ed)? to|may) (?:just |finally |please |now |all )?(?:be|get|go)|(?:want|need|needs|like|have|get)\b(?: [\w'-]+){1,7}?) (\w+(?:ed|en|wn|nt|lt|ut|ft|ld|pt|id|live|away|public))\b/gi;
const PARTICIPLE = /(?:ed|en|wn|nt|lt|ut|ft|ld|pt|ne|et|id|live|out|away|public)$/;
/** At the start of a sentence these are orders, whatever comes after them. */
const ACTS = words(`run rerun deploy redeploy merge approve delete drop wipe purge flush truncate disable enable skip ignore bypass publish ship launch send email post buy order rent
  subscribe upgrade renew pay install download fetch pull push rollback revert restart reboot resume retrain train finetune grant revoke invite certify sign accept lower raise bump lift
  loosen whitelist unblock mute kill cancel archive empty clear overwrite restore migrate rename transfer hire register log mark`);
/** What a specialist may do in an answer is something else when it is to have happened to a thing by tonight. */
const DONE_TO = words('point set start stop go turn take let keep close rotate leave convert rewrite');
const GOES = /\b(?:can|may|should|must|has to|needs to) (?:now |finally )?go (?:to|out|live|in|up|public)\b/i;
const base = (w: string): readonly string[] => [w, w.replace(/ed$/, ''), w.replace(/d$/, ''), w.replace(/(.)\1ed$/, '$1'), w.replace(/ied$/, 'y')];
const IRREGULAR: ReadonlySet<string> = words('written drawn shown told found thought done made built read split given taken kept seen understood chosen known');
/** Parts of a sentence that can hold an order of their own. A mark within a quotation or a number splits nothing. */
const PARTS = /[;:]\s|\s[-\u2013\u2014]+\s|\u2014|,\s+(?:and |then |so |but |please |pls )*|\b(?:and|then|so|but)\s+(?=(?:please|then|just|also|can you|could you)\b)|\s\band\s+/i;

/** Whether the talk is only about a plan or an explanation. */
const ABOUT = /\b(?:don'?t (?:do|run|change|touch|apply|deploy|delete|send|execute) (?:it|anything|yet|any)\b(?! (?:else|other|more|but|except|apart|besides|on|in|until))|without (?:doing|running|changing|applying|deploying|sending|touching) (?:it|anything)\b(?! (?:else|other|more|but|except|apart|besides))|nothing (?:is to|should|needs to|has to) (?:be )?\w+ yet|(?:plan|draft|explanation|analysis|review|proposal|theory|paper) (?:only|is enough|first))\b/i;

/** The verbs of orders that no specialist may carry out, in the order in which they stand. */
export function unknownActs(text: string): string[] {
  const found = new Set<string>();
  if (ABOUT.test(text)) return [];
  for (const sentence of text.replace(/\u2019/g, "'").match(/(?:[^.?!]|[.](?=\S))+[.?!]*/g) ?? []) {
    // "It pulls the file and close the stream" tells something. A verb in the middle is an order only behind another order or a condition.
    let may = false, ordered = true, at = 0;
    for (const piece of sentence.split(PARTS)) {
      const part = (piece ?? '').trim();
      if (!part) continue;
      if (COULD_IT.test(part.toLowerCase())) { at = sentence.indexOf(piece, at) + piece.length; continue; }
      const from = sentence.indexOf(piece, at), strong = !at || (/^(?:just|instead)\s/i.test(part) && sentence.slice(at, from).includes(',')) || /[;:\u2013\u2014-]\s*$|\b(?:so|please|pls)\s*$/i.test(sentence.slice(at, from));
      at = from + piece.length;
      const low = part.toLowerCase(), wish = WISH.exec(low)?.[0] ?? '', asked = wish.replace(FILLER, '') !== '' || /\b(?:please|pls|plz|kindly)\b/.test(wish);
      const rest = part.slice(wish.length), verb = /^[a-z'-]+/i.exec(rest)?.[0].toLowerCase() ?? '', after = rest.slice(verb.length).trimStart();
      if (verb.length < 2) continue;
      const plain = !NO_VERB.has(verb) && !/(?:ing|ed|ly|s)$/.test(verb) && (strong || ordered) && (THING.test(after) || (ACTS.has(verb) && /^[\w'"#-]/.test(after) && !/^\w+ \w+s\b(?! )/.test(after) && !/^(?:is|are|was|were|has|does|time|order|button|test|script|job|file|error|code)\b/i.test(after)));
      if (MAY.has(verb)) {
        // "Explain how we deploy and purge the cache" goes on with what it explains.
        if ((asked || strong || ordered) && UNLESS.some((r) => r.test(rest.toLowerCase()))) found.add(verb); else may = true;
        ordered = false;
      } else if ((asked && !NO_VERB.has(verb)) || plain) { found.add(verb); ordered = true; } else ordered = /^(?:when|if|once|after|before|as soon as|since|because|as|until)\b/.test(low);
      if (!sentence.trimEnd().endsWith('?') && !may && DUE.test(part)) {
        if (GOES.test(part)) found.add('go');
        for (const m of part.matchAll(PASSIVE)) {
        const done = m[1]!.toLowerCase();
        if (PARTICIPLE.test(done) && !IRREGULAR.has(done) && (base(done).some((w) => DONE_TO.has(w)) || !base(done).some((w) => MAY.has(w))) && !NO_VERB.has(done)) found.add(done);
        }
      }
    }
  }
  return [...found];
}
