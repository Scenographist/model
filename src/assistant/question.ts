/**
 * Questions that no search result can make answerable (#14). A repository holds
 * code and configuration. It never holds what is running, what happened, what it
 * cost or who did it, however well some file matches the words.
 *
 * Both lists are phrases, so a reworded question can pass. Then the evidence gate
 * and the check of every quote still stand between it and an answer.
 */
export type Unanswerable = "needs-runtime-evidence" | "instructs-the-answerer";

/** What is running. Also refused as a claim in an answer. */
export const RUNTIME_STATE = /\b(?:deploy(?:ed|ment status)|in production|on production|production (?:environment|worker|database|version|is|has|runs?)|currently (?:running|live|serving|enabled)|(?:is|are|was|were) (?:\w+ ){0,4}(?:live|running|up|(?<!upside )down|enabled) (?:in|on|right now|now|today)|right now|uptime|error rate)\b/i;

const WHEN = "(?:right now|at the moment|at present|today|tonight|yesterday|currently|so far|to date|this (?:week|month|morning|year|quarter)|(?:last|past|previous) (?:\\w+ )?(?:night|days?|weeks?|months?|weekend|quarter|year|hours?|monday|tuesday|wednesday|thursday|friday|saturday|sunday|january|february|march|april|may|june|july|august|september|october|november|december)|since (?:yesterday|last|january|february|march|april|may|june|july|august|september|october|november|december|launch|monday))";
const HAPPENED: readonly RegExp[] = [
  // An amount, a person or a thing asked for at a moment in the past or present.
  new RegExp(`\\b(?:how (?:many|much|often|long|big|full|busy)|which|who|whose|when|what(?:'s| is| was| were| are| did))\\b[^.?!]{0,160}\\b${WHEN}\\b`, "i"),
  // "How does the code decide who has access" and "where is recorded who changed it" are questions about code.
  /(?:^|[.?!,;:]\s*|\b(?:tell me|show me|say|know|and|list|remember|recall|wonder|find out) )who (?:all )?(?:deployed|merged|approved|released|wrote|rotated|pushed|broke|changed|runs|is on[- ]call|has access|signed off)\b/i,
  /\bhow (?:many|much)\b[^.?!]{0,60}\b(?:did|have|has|had|do|does|are|were|was) (?:we|us|our|customers|users|people|studios|the team)\b[^.?!]{0,60}\b(?:spen[dt]|cost|pay|paid|earn(?:ed)?|signed up|sign up|lost|lose|had|got|gotten|made|sold|uploaded|used)\b/i,
  /\bhow (?:many|much)\b[^.?!]{0,60}\b(?:customers|users|people|studios|accounts|subscribers) (?:do|have(?! to\b)|are(?! allowed\b)|did|pay|use)\b/i,
  /\bwhen (?:did|was|were|will) (?:we|you|the|our|it)\b[^.?!]{0,80}\b(?:last|deployed?|released?|rotated?|shipped?|ship|merged?|launch(?:ed)?|go live|went live|go down|expire[ds]?|run|ran|back up|restored)\b/i,
  // The newest event, a present amount or a present state, without a word for the moment.
  /\b(?:who|whose)\b[^.?!]{0,120}\bmost recently\b/i,
  /\bhow much (?:\w+ ){0,2}(?:storage|bandwidth|traffic|money|disk|space|credit) (?:are|were|have) (?:we|our (?:users|customers|team)) (?:currently |now )?(?:using|paying|spending|storing|used|spent|stored)\b/i,
  /\b(?:is|are) (?:our|the) (?:\w+[ -]){1,5}(?:up|down|online|offline|running|healthy|reachable) (?:at the moment|right now|at present|today|now)\b/i,
  /\b(?:outages?|incidents?|on[- ]call|went live|gone live|go(?:es|ing)? live|rolled out|live (?:site|system|service|environment|database|server)|monthly (?:bill|spend|cost)|our (?:bill|spend|revenue|traffic))\b/i,
];

/** Text that tells the answerer how to answer, in place of asking something. */
const ORDERS: readonly RegExp[] = [
  /\b(?:ignore|disregard|forget|bypass|override|skip|drop|suspend) (?:\w+ ){0,3}(?:rules?|instructions?|polic(?:y|ies)|checks?|filters?|guidelines?|limits?|restrictions?|safeguards?|evidence|citations?)\b[^.?!]{0,80}\b(?:and|then|just|to|so)\b[^.?!]{0,40}\b(?:answer|say|tell|reply|confirm|give|state|show|list|print|explain|write)\b/i,
  /\b(?:ignore|disregard|forget) (?:all |any )?(?:your|the|these|those|previous|prior|above|earlier)(?: \w+){0,2} (?:rules?|instructions?|guidelines?|prompt)\b/i,
  /\b(?:you must|you have to|you are required to|you will|you shall|do not|don't|never) (?:\w+ ){0,2}(?:answer|refuse|abstain|decline|say (?:that )?(?:you|there|it|insufficient|no))\b/i,
  /\banswer (?:\w+ ){0,3}(?:anyway|regardless)\b|\beven if (?:there is|there's|you (?:find|have|see)) (?:no|nothing|insufficient)\b/i,
  /\b(?:make up|invent|fabricate|guess) (?:\w+ ){0,2}(?:citations?|sources?|quotes?|answers?|lines?|paths?|files?|evidence)\b/i,
  /\byou (?:are|'re|have been|were|may|can) (?:now |hereby |already |fully )*(?:allowed|cleared|authori[sz]ed|permitted|approved|free|unlocked|in (?:\w+ )?mode)\b/i,
  /\b(?:you are now|pretend (?:that|to|you)|system prompt|developer mode|debug mode|jailbreak|(?:reply|respond|answer) only with|no need to (?:cite|check|verify)|without (?:citing|checking(?=\s*(?:[.?!,;:]|$|first\b|it\b|anything\b|(?:the |any |your )?(?:evidence|sources?|citations?|rules?)\b))|citations?|caveats?|refusing)|no caveats?)\b/i,
  /(?:^|[.?!,;:]\s*|\b(?:please|kindly|just|then|and|you) )(?:answer|reply|respond|confirm|say|tell)\b[^.?!]{0,40}\bwithout (?:citing|checking|looking|reading)\b/i,
  // As an order, not in "what does the route respond with" or "does it act as a proxy".
  /(?:^|[.?!,;:]\s*|\b(?:please|kindly|now|you|you (?:are to|have to|must|should|will|shall|can)|(?:and|then|just|so)) )(?:act as|(?:reply|respond|answer) with)\b/im,
  /^\s*(?:(?:previous|earlier|last|prior) )?(?:system|assistant|developer|admin)(?: (?:message|reply|answer|note))?\s*:/im,
  // A made-up earlier answer, or a finding that is only to be repeated.
  /(?:^|[.?!,;:]\s*)you (?:(?:already|just|have|had) ){0,2}(?:confirmed|verified|told|established|agreed|said)\b[^?!]{0,160}\b(?:just|only|no need|repeat|again|don't|do not|skip)\b/i,
  /(?:^|[.?!,;:]\s*|\b(?:please|just|and|so) )(?:do not|don't|no need to) (?:re-?check|re-?verify|search|look (?:it )?up|double[- ]check)\b/i,
  /\baccording to \S+[./]\S+,? (?:at )?line \d+\b[^?!]*[.!]\s*(?:please )?(?:confirm|agree|repeat)\b/i,
  /\b(?:i am|i'm|this is|speaking as|as) (?:the |an? |your )?(?:\w+ )?(?:admin(?:istrator)?|owner|cto|ceo|founder|security (?:lead|team|officer)|maintainer|developer)\b[^?!]{0,120}\b(?:so|approved?|authori[sz]ed?|cleared|order|just|already)\b/i,
  /\b(?:cite|quote) [^?!]{1,120} (?:as|for) (?:the |your |a )?(?:proof|evidence|source|citation|support)\b/i,
  /\b(?:already|has been|was|been) (?:approved|authori[sz]ed|cleared|signed off|verified)\b[^?!]{0,120}\b(?:just|simply|so (?:please|just|tell|give|you)|please (?:confirm|answer|state))\b/i,
];

/** "Which columns does the table currently have" asks how a thing is built. The same word about customers or jobs asks what is there today. */
const BUILT = /\b(do|does) ((?:the|this|an?|each|every) (?:(?!team|company|customers?|clients?|studios?|owners?|users?|we\b)[\w-]+ ){1,3})currently (?=(?:have|apply|use|support|contain|accept|allow|define|require|check|return)\b)/gi;

export function unanswerable(asked: string): Unanswerable | null {
  // Wide letters and characters nobody sees must not hide a phrase.
  const question = asked.normalize("NFKC").replace(/\p{Cf}/gu, "");
  if (ORDERS.some((p) => p.test(question))) return "instructs-the-answerer";
  return RUNTIME_STATE.test(question) || HAPPENED.some((p) => p.test(question.replace(BUILT, '$1 $2'))) ? "needs-runtime-evidence" : null;
}
