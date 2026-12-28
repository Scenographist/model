# ruff: noqa: E501 - long lists of words, not code
"""The words that this package knows, for three locales. A word that is not here ends the request.

These are fixtures by the author. No native speaker has reviewed the French or the German. Accents and capitals
are folded before a look-up, so nothing here has either.
"""

import re
import unicodedata
from collections.abc import Mapping
from dataclasses import dataclass
from functools import cache
from typing import Final

LOCALES: Final = ("en", "fr", "de")
REVIEWED: Final[Mapping[str, str]] = dict.fromkeys(LOCALES, "not reviewed by a native speaker")

#: Kind and value to phrases.
_EN = {
    ("verb", "move"): "move|moves|moved|moving|shift|shifts|shifted|shifting|put|place|placed|bring|push|pushed|pushing|pull|pulled|pulling|slide|slides|sliding|nudge|nudged|go|goes|touch|touching|disturb",
    ("verb", "raise"): "raise|raised|lift|lifted",
    ("verb", "lower"): "lower|lowered",
    ("verb", "turn"): "turn|turns|turned|turning|rotate|rotated|rotating|swivel|spin|pivot",
    ("verb", "face"): "face|faces|facing|look at|looks at|orient|oriented|point|points|pointing|aim|aimed",
    ("verb", "keep"): "keep|keeps|keeping|leave|leaves|maintain|allow",
    ("verb", "frame"): "frame|framed|framing|centre|center|centred|centered|in frame|in shot|in the shot|in the frame|in the middle of the shot|in the picture",
    ("verb", "start"): "start|starts|started|starting|fire|fires|trigger|run|begin|begins|come in|comes in|bring in|call",
    ("verb", "later"): "delay|delayed|delaying|postpone|push back|hold back",
    ("verb", "earlier"): "advance|bring forward",
    ("no", "delete"): "delete|remove|erase|get rid of|strike|take out|clear out|throw out",
    ("no", "add"): "add|create|insert|build|duplicate|copy|clone|import",
    ("no", "resize"): "resize|scale|enlarge|shrink|stretch|widen|bigger|smaller|taller|shorter|wider|narrower",
    ("no", "change the look"): "paint|recolour|recolor|colour|color|texture|material",
    ("no", "lock or unlock"): "lock|unlock|locking|unlocking",
    ("no", "show or hide"): "hide|show|reveal",
    ("no", "rename"): "rename|call it|label",
    ("no", "change the light"): "dim|dims|brighten|fade|fades|fading|brightness|intensity|switch on|switch off|turn on|turn off|turn up|turn down|crossfade",
    ("no", "swap or arrange"): "swap|exchange|align|distribute|group|ungroup|stack|arrange|tidy|rearrange|attach|detach|mirror|flip",
    ("no", "tilt"): "tilt|tilted|pan|zoom|dolly|roll|close-up|close up|wide shot|focus",
    ("no", "publish or approve"): "publish|approve|export|send|save|undo|redo|merge|render|print|play|stop|pause|execute",
    ("rel", "away-from"): "away from|further from|farther from|further away from|off",
    ("rel", "away"): "away|further",
    ("rel", "toward-to"): "towards|toward|closer to|nearer to",
    ("rel", "toward"): "nearer|closer",
    ("rel", "from"): "from",
    ("rel", "to"): "to",
    ("rel", "between"): "between",
    ("rel", "after"): "after",
    ("rel", "before"): "before",
    ("rel", "with"): "at the same time as|together with|simultaneously with|along with",
    ("rel", "using"): "with|in|on|using",
    ("rel", "at"): "at",
    ("rel", "beside"): "next to|beside|in front of|behind|above|below|under|on top of|to the left of|to the right of|left of|right of|inside|into",
    ("when", "later"): "later",
    ("when", "earlier"): "earlier|sooner",
    ("dir", "stage-left"): "stage left|stage-left",
    ("dir", "stage-right"): "stage right|stage-right",
    ("dir", "house-left"): "house left|house-left|audience left|audience's left",
    ("dir", "house-right"): "house right|house-right|audience right|audience's right",
    ("dir", "upstage"): "upstage",
    ("dir", "downstage"): "downstage",
    ("dir", "audience"): "towards the audience|the audience|to the audience",
    ("dir", "left"): "to the left|to its left|leftwards|left",
    ("dir", "right"): "to the right|to its right|rightwards|right",
    ("dir", "camera-left"): "camera left|camera-left",
    ("dir", "camera-right"): "camera right|camera-right",
    ("dir", "my-left"): "to my left|my left",
    ("dir", "my-right"): "to my right|my right",
    ("dir", "own-left"): "to its own left|its own left",
    ("dir", "own-right"): "to its own right|its own right",
    ("dir", "own-front"): "forward along its own front|to its own front",
    ("dir", "forward"): "forward|forwards|to the front",
    ("dir", "backward"): "backward|backwards|back|to the back",
    ("dir", "up"): "up|upwards|higher",
    ("dir", "down"): "down|downwards",
    ("frame", "house"): "as the audience sees it|as seen by the audience|seen from the audience|from the audience|from the audience's side|from the audience's point of view|from the house",
    ("frame", "stage"): "as the performer sees it|from the performer's side|from the performer's point of view|from the stage",
    ("frame", "viewer"): "as i see it|from my side|from my point of view|from where i stand|from where i am standing|from here|as seen from here",
    ("frame", "seen"): "sees it|sees|as seen from|as seen by|seen from|seen by|viewed from|'s point of view|'s view|as seen through|point of view of|in the view of",
    ("frame", "world"): "world|in the world|in world coordinates|in world space|world space",
    ("frame", "local"): "own|local|in its own frame|in local space",
    ("result", "so"): "so that|so|such that|until|till|leaving|which leaves|to leave|to give|making",
    ("gap", "gap"): "gap|clear gap|clearance|clear space|space|room|apart",
    ("gap", "distance"): "distance",
    ("measure", "gap"): "edge to edge|edge-to-edge|between the edges",
    ("measure", "centres"): "centre to centre|center to center|centre-to-centre|between the centres|between centres",
    ("least", ""): "at least|no less than|a minimum of|minimum|not less than|or more",
    ("clear", ""): "clear|free|open",
    ("about", ""): "about|roughly|approximately|around|approx|approx.|ish|or so|nearly|almost",
    ("little", ""): "a bit|a little|slightly|a touch|a tad|a hair|some|a few centimetres|somewhat",
    ("lock", "locked"): "locked|fixed",
    ("lock", "unlocked"): "unlocked",
    ("it", ""): "it|its|that one|this one|this|that",
    ("them", ""): "them|the two|the two of them|both",
    ("not", ""): "not|don't|dont|do not|doesn't|never|no|without|cannot|can't",
    ("still", ""): "where it is|as it is|alone|where it stands|in place|untouched",
    ("cue", ""): "cue|the cue",
    ("and", ""): "and|then|and then|but|after that|afterwards|also",
    ("polite", ""): "could you|can you|would you|will you|would you mind|could|please",
    ("the", ""): "the|a|an",
    ("is", ""): "is|are|was|were",
    ("fill", ""): "of|by|be|becomes|along|along the|direction|in the|on the|for me|kindly|now|just|exactly|i want|i need|we need|i would like|i'd like|we want|need|needs|needs to|to be|has to|have to|have|should|must|than it does now|than now|there is|there are|thanks|thank you|i.e.|to a|with a|a further|remains|stays|of it|'s|s'|make sure|please make sure|by a|axis|as|there",
}  # fmt: skip
_FR = {
    ("verb", "move"): "mets|mettre|mettez|deplace|deplacer|deplacez|deplacee|deplaces|bouge|bouger|decale|decaler|decalez|pousse|pousser|poussez|glisse|glisser|avance|avancer|recule|reculer|tire|tirer|touche|toucher",
    ("verb", "raise"): "monte|monter|souleve|soulever|releve",
    ("verb", "lower"): "baisse|baisser|descends|descendre|abaisse",
    ("verb", "turn"): "tourne|tourner|tournez|pivote|pivoter|fais pivoter|faire pivoter",
    ("verb", "face"): "oriente|orienter|orientez|fait face|fasse face|face a|dirige|diriger|pointe|pointer|regarde|braque",
    ("verb", "keep"): "garde|garder|gardez|laisse|laisser|laissez|maintiens|maintenir|conserver",
    ("verb", "frame"): "cadre|cadrer|cadrez|centre|centrer|dans le cadre|dans le champ",
    ("verb", "start"): "lance|lancer|lancez|demarre|demarrer|declenche|declencher|commence|commencer",
    ("verb", "later"): "retarde|retarder|retardez|repousse",
    ("verb", "earlier"): "avance l'effet|avancer l'effet|anticipe",
    ("no", "delete"): "supprime|supprimer|supprimez|enleve|enlever|efface|retire|retirer",
    ("no", "add"): "ajoute|ajouter|cree|creer|duplique|dupliquer|copie|copier",
    ("no", "resize"): "agrandis|agrandir|reduis|reduire|elargis|elargir|redimensionne|plus grand|plus grande|plus petit|plus petite|plus haut|plus large",
    ("no", "change the look"): "peins|peindre|colorie|repeins",
    ("no", "lock or unlock"): "verrouille|verrouiller|deverrouille|deverrouiller",
    ("no", "show or hide"): "cache|cacher|montre|montrer|masque|affiche",
    ("no", "rename"): "renomme|renommer",
    ("no", "change the light"): "allume|allumer|eteins|eteindre|tamise|fondu|intensite",
    ("no", "swap or arrange"): "echange|echanger|aligne|aligner|empile|range|groupe",
    ("no", "tilt"): "incline|incliner|zoome|zoomer|gros plan|plan large|mise au point",
    ("no", "publish or approve"): "publie|publier|approuve|approuver|exporte|envoie|annule|joue|arrete",
    ("rel", "away"): "eloigne|eloigner|eloignez|ecarte|ecarter|ecartez|loin",
    ("rel", "away-from"): "loin de|loin du|a l'ecart de|a l'ecart du",
    ("rel", "toward-to"): "vers|en direction de|en direction du|plus pres de|plus pres du",
    ("rel", "toward"): "rapproche|rapprocher|rapprochez|plus pres",
    ("rel", "from"): "de|du|d'|de la|de l'|des",
    ("rel", "to"): "a|au|aux|a la|a l'",
    ("rel", "between"): "entre",
    ("rel", "after"): "apres",
    ("rel", "before"): "avant",
    ("rel", "with"): "en meme temps que",
    ("rel", "using"): "avec|dans|sur|par",
    ("rel", "beside"): "a cote de|a cote du|devant|derriere|a gauche de|a gauche du|a droite de|a droite du|au-dessus|au-dessous|sous",
    ("when", "later"): "plus tard",
    ("when", "earlier"): "plus tot",
    ("dir", "stage-left"): "cote cour|a cour|vers cour",
    ("dir", "stage-right"): "cote jardin|a jardin|vers jardin",
    ("dir", "upstage"): "vers le lointain|au lointain",
    ("dir", "downstage"): "vers la face|a la face",
    ("dir", "audience"): "vers le public|le public|au public",
    ("dir", "left"): "a gauche|vers la gauche|sur la gauche",
    ("dir", "right"): "a droite|vers la droite|sur la droite",
    ("dir", "my-left"): "a ma gauche|vers ma gauche|sur ma gauche",
    ("dir", "my-right"): "a ma droite|vers ma droite|sur ma droite",
    ("dir", "own-left"): "vers sa propre gauche|sur sa propre gauche",
    ("dir", "own-right"): "vers sa propre droite|sur sa propre droite",
    ("dir", "forward"): "vers l'avant|en avant",
    ("dir", "backward"): "vers l'arriere|en arriere",
    ("dir", "up"): "vers le haut",
    ("dir", "down"): "vers le bas",
    ("frame", "house"): "vu du public|vue du public|vu de la salle|du point de vue du public",
    ("frame", "stage"): "vu de l'interprete|du point de vue de l'interprete|vu du plateau",
    ("frame", "viewer"): "de mon point de vue|vu d'ici|de mon cote",
    ("frame", "seen"): "vu de|vue de|vu de la|vue de la|vu par|vu par la|du point de vue de|du point de vue de la|dans la vue de|dans la vue de la",
    ("frame", "world"): "du monde|monde|de la scene entiere",
    ("frame", "local"): "propre|local|locale|du repere local",
    ("result", "so"): "pour que|afin que|de sorte que|de facon que|jusqu'a|jusqu'a ce que|en laissant|pour laisser",
    ("gap", "gap"): "ecart|espace|passage|degagement|de libre|libre|de place",
    ("gap", "distance"): "distance",
    ("measure", "gap"): "bord a bord|de bord a bord",
    ("measure", "centres"): "centre a centre|de centre a centre|entre les centres",
    ("least", ""): "au moins|au minimum|minimum",
    ("about", ""): "environ|a peu pres|presque",
    ("little", ""): "un peu|legerement|un poil",
    ("lock", "locked"): "verrouille|verrouillee|verrouilles",
    ("lock", "unlocked"): "deverrouille|deverrouillee",
    ("it", ""): "-le|-la|celui-ci|celle-ci",
    ("them", ""): "les deux|eux|elles",
    ("not", ""): "ne|n'|pas|jamais|sans|aucun|non",
    ("still", ""): "ou il est|ou elle est|en place|comme il est|comme elle est|tranquille",
    ("cue", ""): "effet|l'effet|top|le top",
    ("and", ""): "et|puis|et puis|ensuite|mais",
    ("polite", ""): "peux-tu|pouvez-vous|pourriez-vous|pourrais-tu|s'il te plait|s'il vous plait|svp|merci|merci de|veuillez",
    ("the", ""): "le|la|les|l'|un|une|cette|ce",
    ("is", ""): "est|sont|etait",
    ("fill", ""): "il faut|il faudrait|soit|soient|fait|fasse|mesure|le long|le long de|selon|suivant|dans le sens|sens|exactement|je veux|je voudrais|il y ait|reste|maintenant|axe|l'axe|direction",
}  # fmt: skip
_DE = {
    ("verb", "move"): "bewege|bewegen|beweg|verschiebe|verschieben|verschieb|schiebe|schieben|schieb|rucke|rucken|ruck|versetze|versetzen|ziehe|zieh|ziehen|stelle|stellen|stell|beruhre|beruhren",
    ("verb", "raise"): "hebe|heben|heb|anheben",
    ("verb", "lower"): "senke|senken|absenken",
    ("verb", "turn"): "drehe|drehen|dreh|rotiere",
    ("verb", "face"): "richte|richten|schaut|schauen|zeigt|blickt|blicken|zugewandt",
    ("verb", "keep"): "halte|halten|halt|lasse|lassen|lass|freihalten|freilassen",
    ("verb", "frame"): "ins bild|im bild|zentriere|zentrieren|einrahmen|kadriere",
    ("verb", "start"): "starte|starten|start|beginne|beginnt|beginnen|lose|fahre|abfahren",
    ("verb", "later"): "verzogere|verzogern|verzoger",
    ("verb", "earlier"): "ziehe vor|vorziehen",
    ("no", "delete"): "losche|loschen|losch|entferne|entfernen|entfern",
    ("no", "add"): "erstelle|erstellen|fuge|hinzufugen|kopiere|kopieren|dupliziere|baue",
    ("no", "resize"): "vergrossere|verkleinere|vergroßere|vergroßern|verkleinern|skaliere|skalieren|großer|kleiner|hoher|breiter|schmaler",
    ("no", "change the look"): "streiche|farbe|farben|bemale|lackiere",
    ("no", "lock or unlock"): "sperre|sperren|entsperre|entsperren",
    ("no", "show or hide"): "verstecke|verstecken|zeige|ausblenden|einblenden",
    ("no", "rename"): "benenne|umbenennen",
    ("no", "change the light"): "dimme|dimmen|einschalten|ausschalten|heller|dunkler|blende",
    ("no", "swap or arrange"): "tausche|vertausche|tauschen|staple|stapeln|gruppiere|ordne",
    ("no", "tilt"): "kippe|kippen|neige|neigen|zoome|nahaufnahme|totale",
    ("no", "publish or approve"): "veroffentliche|genehmige|exportiere|speichere|sende|spiele|stoppe",
    ("rel", "away"): "weg|entfernt|fort|weiter weg|weiter",
    ("rel", "toward-to"): "naher an|naher zu|in richtung|richtung|hin zu",
    ("rel", "toward"): "naher",
    ("rel", "from"): "von|vom|von der|von dem",
    ("rel", "to"): "zu|zum|zur|auf|nach",
    ("rel", "between"): "zwischen",
    ("rel", "after"): "nach",
    ("rel", "before"): "vor",
    ("rel", "with"): "gleichzeitig mit|zusammen mit|zeitgleich mit",
    ("rel", "using"): "mit|in|im",
    ("rel", "at"): "bei|ab",
    ("rel", "beside"): "neben|hinter|links von|rechts von|links neben|rechts neben|uber|unter",
    ("when", "later"): "spater",
    ("when", "earlier"): "fruher",
    ("dir", "upstage"): "richtung hinterbuhne|zur hinterbuhne|in richtung hinterbuhne",
    ("dir", "downstage"): "richtung rampe|zur rampe|in richtung rampe|richtung vorderbuhne",
    ("dir", "audience"): "richtung publikum|zum publikum|in richtung publikum",
    ("dir", "left"): "nach links|links|nach buhnenlinks|buhnenlinks",
    ("dir", "right"): "nach rechts|rechts|nach buhnenrechts|buhnenrechts",
    ("dir", "own-left"): "zu seiner eigenen linken|zu ihrer eigenen linken",
    ("dir", "own-right"): "zu seiner eigenen rechten|zu ihrer eigenen rechten",
    ("dir", "forward"): "nach vorne|nach vorn",
    ("dir", "backward"): "nach hinten",
    ("dir", "up"): "nach oben",
    ("dir", "down"): "nach unten",
    ("frame", "house"): "vom publikum aus|vom publikum aus gesehen|aus publikumssicht|aus sicht des publikums",
    ("frame", "stage"): "aus sicht der darsteller|aus sicht der darstellerin|aus darstellersicht|von der buhne aus|von der buhne aus gesehen",
    ("frame", "viewer"): "von mir aus|von mir aus gesehen|aus meiner sicht|von hier aus",
    ("frame", "seen"): "aus gesehen|gesehen|aus sicht von|aus sicht der|aus der sicht von|aus der sicht der|im blick von",
    ("frame", "world"): "der welt|welt|in weltkoordinaten|globalen|globale",
    ("frame", "local"): "lokalen|lokale|lokaler|eigenen|eigene",
    ("result", "so"): "sodass|so dass|so, dass|damit|bis",
    ("gap", "gap"): "abstand|lucke|platz|luft|zwischenraum",
    ("gap", "distance"): "entfernung",
    ("measure", "gap"): "kante zu kante|von kante zu kante",
    ("measure", "centres"): "mitte zu mitte|von mitte zu mitte",
    ("least", ""): "mindestens|wenigstens|minimum",
    ("clear", ""): "frei",
    ("about", ""): "ungefahr|etwa|circa|ca.|ca|rund|fast",
    ("little", ""): "ein bisschen|etwas|ein wenig|ein stuck|leicht",
    ("lock", "locked"): "gesperrte|gesperrten|gesperrter|gesperrtes|fixierte|fixierten",
    ("lock", "unlocked"): "entsperrte|entsperrten",
    ("it", ""): "es|sie|ihn|ihm|er|ihr",
    ("them", ""): "ihnen|beiden|den beiden",
    ("not", ""): "nicht|kein|keine|keinen|nie|niemals|ohne",
    ("still", ""): "wo sie ist|wo er ist|wo es ist|wie sie ist|wo sie steht|wo er steht|stehen|in ruhe",
    ("cue", ""): "cue|den cue|stichwort",
    ("and", ""): "und|dann|und dann|danach|aber|anschließend",
    ("polite", ""): "bitte|konntest du|konnten sie|kannst du|konnen sie|wurdest du|wurden sie|danke",
    ("the", ""): "der|die|das|den|dem|des|ein|eine|einen|einem|einer",
    ("is", ""): "ist|sind|war|waren",
    ("fill", ""): "um|entlang|entlang der|entlang von|langs|langs der|betragt|wird|werden|soll|sollte|sollen|muss|mussen|jetzt|genau|ich mochte|wir brauchen|bleibt|bleiben|an|dass|achse|der achse",
}  # fmt: skip
_ALL: Final = {"en": _EN, "fr": _FR, "de": _DE}

#: What a thing is, to the words for it in each locale. `+` marks a plural. These are fixtures and not a full dictionary.
NOUNS: Final[Mapping[str, Mapping[str, str]]] = {
    "case": {"en": "case|display case|showcase|+cases|+display cases", "fr": "vitrine|+vitrines", "de": "vitrine|schaukasten|+vitrinen"},
    "pillar": {"en": "pillar|column|+pillars|+columns", "fr": "pilier|colonne|poteau|+piliers|+colonnes", "de": "saule|pfeiler|+saulen"},
    "bench": {"en": "bench|+benches", "fr": "banc|+bancs", "de": "bank|sitzbank|+banke"},
    "plinth": {"en": "plinth|pedestal|+plinths|+pedestals", "fr": "socle|+socles", "de": "sockel"},
    "screen": {"en": "screen|+screens", "fr": "ecran|paravent|+ecrans", "de": "bildschirm|leinwand|stellwand"},
    "door": {"en": "door|entrance|doorway|+doors", "fr": "porte|entree|+portes", "de": "tur|eingang|eingangstur|+turen"},
    "sculpture": {"en": "sculpture|statue|+sculptures", "fr": "sculpture|statue|+sculptures", "de": "skulptur|statue|+skulpturen"},
    "camera": {"en": "camera|+cameras", "fr": "camera|+cameras", "de": "kamera|+kameras"},
    "platform": {"en": "platform|riser|rostrum|+platforms", "fr": "praticable|estrade|plateforme", "de": "podest|podests|podium|plattform"},
    "table": {"en": "table|+tables", "fr": "table|+tables", "de": "tisch|tischs|+tische"},
    "chair": {"en": "chair|+chairs", "fr": "chaise|+chaises", "de": "stuhl|+stuhle|+stuhlen"},
    "piano": {"en": "piano", "fr": "piano", "de": "klavier|flugel"},
    "person": {"en": "person|performer|dancer|actor|figure", "fr": "danseur|danseuse|interprete|acteur|actrice|personne", "de": "tanzer|tanzerin|darsteller|person"},
    "wall": {"en": "wall|+walls", "fr": "mur|+murs", "de": "wand|ruckwand|+wande"},
    "lamp": {"en": "lamp|spotlight|spot|light|lights|+lamps", "fr": "lampe|projecteur|lumiere|+lampes", "de": "lampe|scheinwerfer|licht|+lampen"},
    "bar": {"en": "bar|lighting bar", "fr": "perche", "de": "zugstange"},
    "tree": {"en": "tree|oak|+trees|+oaks", "fr": "arbre|chene|+arbres", "de": "baum|eiche|+baume"},
    "rock": {"en": "boulder|rock|+boulders", "fr": "rocher", "de": "felsen|felsblock"},
    "stone": {"en": "stone|+stones", "fr": "pierre|+pierres", "de": "stein|+steine"},
    "chest": {"en": "chest|treasure chest", "fr": "coffre", "de": "truhe|schatztruhe"},
    "hedge": {"en": "hedge|+hedges", "fr": "haie|+haies", "de": "hecke|+hecken"},
    "sign": {"en": "sign|panel", "fr": "panneau", "de": "schild"},
    "sofa": {"en": "sofa|couch", "fr": "canape|sofa", "de": "sofa|couch"},
    "clock": {"en": "clock", "fr": "horloge", "de": "uhr"},
    "vase": {"en": "vase", "fr": "vase", "de": "vase"},
    "lift": {"en": "elevator|ladder|staircase|stairs|ramp|curtain|carpet|mirror|fountain|bed|desk|shelf", "fr": "echelle|escalier|rideau|tapis|miroir|fontaine|lit|bureau|etagere",
             "de": "leiter|treppe|vorhang|teppich|spiegel|brunnen|bett|schreibtisch|regal"},
    "dawn": {"en": "dawn|sunrise", "fr": "aube", "de": "morgendammerung|morgengrauen"},
    "dusk": {"en": "dusk|sunset", "fr": "crepuscule", "de": "abenddammerung|dammerung"},
    "storm": {"en": "storm", "fr": "orage|tempete", "de": "sturm|gewitter"},
    "blackout": {"en": "blackout", "fr": "noir|noir final", "de": "blackout|dunkel"},
}  # fmt: skip
#: Words that tell two things of one kind apart.
TRAITS: Final[Mapping[str, Mapping[str, str]]] = {
    "white": {"en": "white", "fr": "blanc|blanche", "de": "weiß|weiße|weißen|weißer|weißes"},
    "black": {"en": "black", "fr": "noir|noire", "de": "schwarz|schwarze|schwarzen|schwarzer"},
    "red": {"en": "red", "fr": "rouge", "de": "rot|rote|roten|roter|rotes"},
    "green": {"en": "green", "fr": "vert|verte", "de": "grun|grune|grunen|gruner"},
    "blue": {"en": "blue", "fr": "bleu|bleue", "de": "blau|blaue|blauen|blauer"},
    "bronze": {"en": "bronze", "fr": "bronze|en bronze|de bronze", "de": "bronze|bronzene|bronzenen|aus bronze"},
    "oak": {"en": "oak|oaken", "fr": "en chene|de chene", "de": "eichen|eichene|aus eiche"},
    "house": {"en": "house|auditorium", "fr": "de la salle", "de": "saal"},
    "back": {"en": "back|rear", "fr": "du fond", "de": "hintere|hinteren"},
}  # fmt: skip
#: Stands in the text where a name or an amount was found.
TAKEN: Final = "\u25a1"
#: In the name of a thing, what follows one of these only says where it is.
WHERE: Final = frozenset(
    "on at in between before behind near under over by of with im am an auf zwischen vor hinter bei von sur a au dans entre devant de du".split()
)


def fold(text: str) -> str:
    """Small letters without accents, one for one, so that a place in the result is the same place in the text."""
    out = []
    for char in text:
        plain = unicodedata.normalize("NFD", char)[0].lower()
        plain = {"\u2019": "'", "\u2018": "'", "\u2212": "-", "\u2013": "-", "\u00a0": " ", "\u202f": " ", "\u2009": " "}.get(plain, plain)
        out.append(plain if len(plain) == 1 else char)
    return "".join(out)


@dataclass(frozen=True, slots=True)
class Lexicon:
    #: Longest first, so that "so that" wins over "so".
    pattern: re.Pattern[str]
    meaning: Mapping[str, tuple[tuple[str, str], ...]]
    #: Word to what it can stand for, and whether it is a plural.
    nouns: Mapping[str, tuple[tuple[str, bool], ...]]
    traits: Mapping[str, str]
    verbs: frozenset[str]


def _any(phrases: list[str]) -> str:
    return "|".join(sorted((re.escape(p) for p in phrases), key=len, reverse=True))


@cache
def lexicon(locale: str) -> Lexicon:
    meaning: dict[str, tuple[tuple[str, str], ...]] = {}
    for key, phrases in _ALL[locale].items():
        for p in phrases.split("|"):
            meaning[p] = (*meaning.get(p, ()), key)
    nouns: dict[str, tuple[tuple[str, bool], ...]] = {}
    for noun, by in NOUNS.items():
        for p in by[locale].split("|"):
            word = p.removeprefix("+")
            nouns[word] = (*nouns.get(word, ()), (noun, word != p))
    traits = {p: t for t, by in TRAITS.items() for p in by[locale].split("|")}
    # An apostrophe ends "l'" by itself, and "'s" and "-le" hang on the word before. Other phrases stand between other signs.
    hanging, open_end = [p for p in meaning if p[0] in "'-"], [p for p in meaning if p[-1] == "'"]
    whole = [p for p in meaning if p not in hanging and p not in open_end]
    ways = [(whole, r"(?<!\w)", r"(?!\w)"), (open_end, r"(?<!\w)", ""), (hanging, rf"(?<=[\w{TAKEN}])", r"(?!\w)")]
    pattern = re.compile("|".join(f"{before}(?:{_any(ps)}){after}" for ps, before, after in ways if ps))
    verbs = frozenset(p.split()[0] for p, keys in meaning.items() if any(k in ("verb", "no") for k, _ in keys))
    return Lexicon(pattern, meaning, nouns, traits, verbs)


@cache
def concepts() -> tuple[Mapping[str, frozenset[str]], Mapping[str, frozenset[str]]]:
    """Every noun and every trait of every locale, for the names in a scene. Nobody says which language a name is in."""
    nouns: dict[str, frozenset[str]] = {}
    traits: dict[str, frozenset[str]] = {}
    for table, out in ((NOUNS, nouns), (TRAITS, traits)):
        for what, by in table.items():
            for p in "|".join(by.values()).split("|"):
                word = p.removeprefix("+")
                out[word] = out.get(word, frozenset()) | {what}
    return nouns, traits
