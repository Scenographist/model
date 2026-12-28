"""The words that the reader of briefs knows, for English and French, each as one sign that the grammar uses.

A word that is not here is never skipped: the grammar finds it left over and asks. An empty sign marks a word that adds
nothing, such as "please". Texts are compared in small letters and without accents, because people leave accents out.
"""

import unicodedata
from collections.abc import Mapping
from typing import Literal, get_args

from ..errors import need

type Locale = Literal["en", "fr"]
LOCALES: tuple[Locale, ...] = get_args(Locale.__value__)


def fold(text: str) -> str:
    """Small letters without accents. Every character stays one character, so places in the text stay the same."""
    plain = {
        "\u2019": "'", "\u2018": "'", "\u2032": "'", "\u2033": '"', "\u201d": '"', "\u201c": '"',
        "\u00a0": " ", "\u202f": " ", "\u2009": " ", "\u2212": "-",
    }  # fmt: skip
    return "".join(plain.get(c) or unicodedata.normalize("NFKD", c)[0].lower()[0] for c in text)


def _table(rows: Mapping[str, str]) -> dict[str, str]:
    out: dict[str, str] = {}
    for sign, phrases in rows.items():
        for phrase in phrases.split("|"):
            need(out.setdefault(phrase, sign) == sign, "WORDS_REFUSED", f"{phrase!r} has two signs")
    return out


_EN = _table({
    "":
        "can we get|could we get|get|could|can|further|directly|goes on|measured|the start of|please|the|a|an|could you|can you|i want|"
        "i would like|i'd like|we need|we want|want|let's|let us|just|that|by|"
        "to|on|its position|is|are|be|has|have|must|should|needs|need|will|would like|you|us|me|make sure|make|now|exactly|on the floor|"
        "of floor|there|this|show|light|cue|sound cue|at all times|always|both|also|too|thanks|thank you|in|time|please make",
    "SOTHAT": "so that|so|while|making sure|whilst|until|till",
    "NEAR": "next to|beside|near|close to|alongside",
    "MOVE UP": "raise|lift|raises",
    "MOVE DOWN": "lower|lowers",
    "PERFORMER": "performer's|the performer's|actor's|the performer's own|from the performer's point of view|as the performer sees it",
    "MOVE":
        "move|moves|moved|shift|shifts|slide|slides|push|pull|bring|nudge|put|place|set|position|go|goes|stand|stands|relocate|carry|drag|hang|"
        "sit|sits|take",
    "TURN": "turn|turns|turned|rotate|rotates|rotated|spin|pivot|swivel",
    "FACE": "face|faces|facing|point|points|look at|looks at|look|looks|turn to face|aim",
    "KEEP":
        "keep|keeping|leaving|leave|maintain|the gap|the distance|"
        "the clearance|allow|hold|guarantee|ensure|keep a gap|keep a gap of|leave a gap of|a gap of|gap of|gap|"
        "clearance of|clearance|distance of|space",
    "START": "start|starts|fire|fires|trigger|triggers|run|play|begin|begins|comes|come|happens|happen|call|launch|hit|hits",
    "DELAY": "delay|delays|postpone|push back|hold back",
    "HASTEN": "bring forward|advance|move up",
    "HIDE":
        "hide|hides|hidden|out of sight|out of view|conceal|out of frame|invisible|cannot see|can't see|must not see|should not see|not see|"
        "not be able to see|not visible|not be visible|not in view",
    "SEE": "see|sees|seen|visible|in view|in sight|in frame|in shot|in the shot|frame|frames|show in frame|able to see|clear view|view",
    "TOUCH": "touches|touch|touching|change|changing|alter|disturb|disturbing",
    "MOVING": "moving|shifting",
    "TURNING": "turning|rotating",
    "NOT": "nobody|no one|do not|don't|dont|not|never|nothing",
    "WITHOUT": "without",
    "ELSE": "anything else|else|everything else|other",
    "INPLACE":
        "exactly where it is|right where it is|exactly where they are|stays exactly where it is|where it is|where they are|in place|"
        "as it is|as they are|still|fixed|unchanged|stays|stay|remains|remain|stays put|stay put|alone|"
        "stays where it is|stay where they are|stay where it is|as is",
    "LEFT": "left|the left|to the left|leftwards|leftward",
    "RIGHT": "right|the right|to the right|rightwards|rightward",
    "STAGELEFT": "stage left|stage-left|towards stage left|toward stage left",
    "STAGERIGHT": "stage right|stage-right|towards stage right|toward stage right",
    "HOUSELEFT": "house left|audience left",
    "HOUSERIGHT": "house right|audience right",
    "UPSTAGE": "upstage|towards the back of the stage",
    "DOWNSTAGE": "downstage",
    "UP": "up|upwards|higher|above",
    "DOWN": "down|downwards|below",
    "FRONT": "in front|forward|forwards|in front of",
    "BACK": "behind|backward|backwards|back",
    "TOWARD": "toward|towards|closer to|nearer to|nearer|closer",
    "AWAY": "away from|further from|farther from|away|further away from",
    "FROM": "from|to within",
    "OF": "of",
    "BETWEEN": "between",
    "AND": "and|&|plus",
    "THEN": "then|after that|afterwards|next|and then|once that is done",
    "BUT": "but|however",
    "WHEN": "when|as soon as",
    "IF": "depending on|if|unless|in case|provided",
    "ATLEAST": "at least|a minimum of|minimum|no less than|not less than|or more|no closer than",
    "ATMOST": "at most|no more than|less than|maximum|within",
    "SEEN":
        "as seen from|seen from|as viewed from|viewed from|from the point of view of|as you see it from|looking from|when seen from|"
        "from the side of|from the perspective of|as seen by|as the",
    "SEESIT": "sees it|sees them|see it",
    "AS": "as",
    "ALONG": "along|on the|along the|axis",
    "WORLD": "world|the world|world's|of the world|in world space",
    "LOCKED": "locked",
    "OWN": "its|its own|their own|his|her|his own|her own|the object's own",
    "PARENT": "in its parent's frame|in the parent's frame|in the frame of its parent|relative to its parent|in its parent frame",
    "FROMABOVE": "from above|seen from above|viewed from above|looking down from above|looking down",
    "CLOCKWISE": "clockwise",
    "COUNTER": "counterclockwise|counter-clockwise|anticlockwise|anti-clockwise",
    "CLEAR":
        "of clear floor|clear floor|clear|of clear space|clear space|clear gap|edge to edge|between their edges|between the edges|"
        "clear space between them|of space|free|"
        "of clearance",
    "MIDDLES":
        "between centres|between centers|between middles|centre to centre|center to center|middle to middle|between their centres|"
        "between their middles|between their centers|measured between middles",
    "AT": "at|at time|at the time",
    "LATER": "later|late",
    "EARLIER": "earlier|sooner|early",
    "AFTER": "after|following",
    "BEFORE": "before|ahead of",
    "WITH": "with|together with|at the same time as|at the same moment as|along with|on the same tick as|exactly with|exactly when",
    "TOGETHER": "together|simultaneously|at the same time|at the same moment",
    "IT": "it|them|that one",
    "FEW": "a bit|a little|slightly|a touch|a few|some|a little bit|a bit more|a hair",
    "APART": "apart",
    "SAMEAMOUNT": "the same amount|the same distance|as much|same",
    "AXISX+": "along +x|along the +x axis|along the +x direction|in the +x direction|on the +x axis|in +x|towards +x|+x",
    "AXISX-": "along -x|along the -x axis|along the -x direction|in the -x direction|on the -x axis|in -x|towards -x|-x",
    "AXISY+": "along +y|along the +y axis|along the +y direction|in the +y direction|on the +y axis|in +y|towards +y|+y",
    "AXISY-": "along -y|along the -y axis|along the -y direction|in the -y direction|on the -y axis|in -y|towards -y|-y",
    "AXISZ+": "along +z|along the +z axis|along the +z direction|in the +z direction|on the +z axis|in +z|towards +z|+z",
    "AXISZ-": "along -z|along the -z axis|along the -z direction|in the -z direction|on the -z axis|in -z|towards -z|-z",
    "AXISX": "along x|along the x axis|on the x axis|in x|x axis",
    "AXISY": "along y|along the y axis|on the y axis|in y|y axis",
    "AXISZ": "along z|along the z axis|on the z axis|in z|z axis",
    "BAD":
        "strike|get rid of|scrap|print out|delete|remove|erase|buy|order|rent|render|paint|repaint|recolour|recolor|colour|color|resize|scale|"
        "enlarge|shrink|bigger|smaller|larger|taller|wider|narrower|double|duplicate|copy|clone|add|create|build|send|email|share|publish|"
        "print|export|rename|dim|brighten|fade|mute|unmute|unlock|lock|generate|swap|replace|cut|stop|louder|quieter|book|hire|animate|film|"
        "record|photograph|download|upload|cancel|design|darker|brighter|shorter|open|close",
})  # fmt: skip
_FR = _table({
    "":
        "surtout|tu|me|lui|plus a|plus au|plus vers|mesure|mesures|mesuree|mesurees|fais|faites|faire|le debut de|le debut du|debut de|"
        "debut du|s'il te plait|s'il vous plait|svp|stp|"
        "merci|le|la|les|l'|un|une|je veux|je voudrais|j'aimerais|il faut|il faudrait|on doit|on peut|peux-tu|pouvez-vous|tu peux|vous pouvez|"
        "peux tu|pouvez vous|faut|veux|que|qu'|doit|doivent|devrait|soit|soient|est|sont|a la|il|on|toujours|bien|exactement|au sol|effet|"
        "l'effet|la conduite|conduite|pour|aussi|egalement|les deux|en tout temps|pouvoir|etre|y|avoir|ait|ce|cette|son emplacement|te|vous|"
        "pourrais-tu|pourriez-vous|maintenant",
    "SOTHAT":
        "jusqu'a ce que|pour que|afin que|afin qu'|pour qu'|de sorte que|de sorte qu'|tout en|en veillant a ce que|de facon a ce que|de facon a",
    "NEAR": "a cote de|a cote du|pres de|pres du|proche de",
    "MOVE UP": "monte|montez|monter|leve|levez|sureleve|surelevez",
    "MOVE DOWN": "descends|descendez|descendre|abaisse|abaissez",
    "MOVE TOWARD": "approche|approchez|approcher|rapproche|rapprochez|rapprocher",
    "MOVE AWAY": "eloigne|eloignez|eloigner|ecarte|ecartez",
    "MOVE":
        "passe|passez|passer|ramener|remonter|deplacee|deplacees|deplace|deplacez|deplacer|bouge|bougez|bouger|decale|decalez|decaler|"
        "pousse|poussez|pousser|tire|"
        "tirez|glisse|glissez|glisser|mets|mettez|mettre|place|placez|placer|pose|posez|poser|amene|amenez|va|positionne|positionnez|translate|"
        "deporte|deportez|installe|installez|remonte|remontez|recule|reculez|reculer|ramene|ramenez",
    "TURN": "tourne|tournez|tourner|pivote|pivotez|pivoter|fais pivoter|faites pivoter|faire pivoter|fais tourner|faites tourner",
    "FACE": "oriente|orientez|orienter|regarde|regarder|face a|fait face a|fasse face a|faire face a|dirige|dirigez|face au|regarde vers",
    "KEEP":
        "l'ecart|l'espace|"
        "garde|gardant|laissant|en gardant|en laissant|gardez|garder|laisse|laissez|laisser|maintiens|maintenez|maintenir|conserve|conservez|"
        "conserver|prevois|prevoyez|un passage de|passage de|passage|un espace de|espace de|un ecart de|ecart de|une distance de|distance de|"
        "respecte|respectez",
    "START":
        "top|topez|debuter|lance|lancez|lancer|demarre|demarrez|demarrer|declenche|declenchez|declencher|commence|commencez|commencer|envoie|"
        "envoyez|envoyer|arrive|arrivent|part|partent|partir|demarrent|commencent|tombe|debute|envoi",
    "DELAY": "retarde|retardez|retarder|repousse|repoussez",
    "HASTEN": "avance|avancez|avancer|anticipe|anticipez",
    "HIDE":
        "cache|cachez|cacher|cachee|caches|cachees|dissimule|dissimulez|masque|masquez|masquer|hors champ|hors cadre|hors de vue|invisible|"
        "hors de la vue|ne voie pas|ne voit pas|ne doit pas voir|ne doive pas voir|pas visible|ne soit pas visible|ne doit pas etre visible|"
        "ne soit pas vu|ne soit pas vue|ne puisse pas voir|ne doit pas etre vue|ne doit pas etre vu",
    "SEE": "apercevoir|apercoit|apercoive|vois|voie|voit|voir|visible|visibles|dans le champ|dans le cadre|cadre|cadrez|cadrer|a l'image|"
        "en vue|dans la vue|filme",
    "TOUCH": "toucher a|touche|touchez|toucher|change|changez|changer|modifie|modifiez|modifier",
    "NOT": "ne|n'|pas|rien|jamais|surtout pas",
    "WITHOUT": "sans",
    "ELSE": "d'autre|autre|le reste|reste du decor|tout le reste",
    "INPLACE":
        "ou il est|ou elle est|ou ils sont|ou elles sont|en place|a sa place|telle quelle|tel quel|ne change pas|fixe|reste|restent|"
        "reste en place|reste ou elle est|reste ou il est|immobile|en l'etat",
    "LEFT": "gauche|a gauche|vers la gauche|sur la gauche|la gauche",
    "RIGHT": "droite|a droite|vers la droite|sur la droite|la droite",
    "HOUSERIGHT": "cote cour|a cour|vers cour|cour|vers la cour|au cour|du cote cour|vers le cote cour",
    "HOUSELEFT": "cote jardin|a jardin|vers jardin|jardin|vers le jardin|au jardin|du cote jardin|vers le cote jardin",
    "UPSTAGE": "cote lointain|du cote du lointain|vers le lointain|au lointain|lointain|vers le fond|vers le fond de scene",
    "DOWNSTAGE": "cote face|du cote de la face|vers la face|a la face|la face|face|vers l'avant-scene|a l'avant-scene|vers l'avant scene",
    "UP": "vers le haut|en haut|plus haut",
    "DOWN": "vers le bas|en bas|plus bas",
    "FRONT": "devant|en avant|vers l'avant",
    "BACK": "derriere|en arriere|vers l'arriere",
    "TOWARD": "vers|en direction de|plus pres de|plus proche de",
    "AWAY": "loin de|plus loin de|loin du|plus loin du|loin des|plus loin des",
    "FROM": "depuis",
    "OF": "de|du|des|d'",
    "BETWEEN": "entre",
    "AND": "ni|et|ainsi que|plus",
    "THEN": "puis|ensuite|apres cela|et puis|apres quoi",
    "BUT": "mais|cependant",
    "WHEN": "quand|lorsque|des que",
    "IF": "selon|si|s'|a condition|sauf si|au cas ou",
    "ATLEAST": "au moins|au minimum|minimum|d'au moins|pas moins de|mini",
    "ATMOST": "au plus|maximum|au maximum|moins de|inferieur a|inferieure a",
    "SEEN":
        "vu de|vue de|vu depuis|vue depuis|vus de|vues de|vu par|vue par|vu du|vue du|vu de la|vue de la|du point de vue de|du point de vue du|"
        "en regardant depuis|quand on regarde depuis|vu des|dans le sens de|vu cote|pour qui regarde depuis",
    "PERFORMER":
        "du point de vue de l'interprete|du point de vue du comedien|de l'interprete|du comedien|de la comedienne|vu de l'interprete|"
        "vu par l'interprete|vue par l'interprete",
    "OWN": "sa|son|sa propre|son propre|leur|leur propre",
    "ALONG": "le long de",
    "WORLD": "du monde",
    "PARENT": "dans le repere de son parent|dans le repere du parent|par rapport a son parent|dans son repere parent|dans le repere parent",
    "FROMABOVE": "vu de dessus|vue de dessus|vu du dessus|vue du dessus|vus de dessus|vues de dessus",
    "CLOCKWISE": "dans le sens horaire|sens horaire|dans le sens des aiguilles d'une montre|dans le sens des aiguilles",
    "COUNTER":
        "dans le sens antihoraire|sens antihoraire|dans le sens inverse des aiguilles d'une montre|dans le sens anti-horaire|sens anti-horaire|"
        "dans le sens trigonometrique|dans le sens contraire des aiguilles d'une montre",
    "CLEAR": "de degagement|degagement|bord a bord|libre|libres|d'espace libre|de vide|entre les bords|de passage libre|d'ecart libre|"
        "d'espace|de passage|degage|degages",
    "MIDDLES":
        "d'axe en axe|entre axes|entre les centres|de centre a centre|centre a centre|entre les milieux|de milieu a milieu|"
        "mesure entre les centres|d'axe a axe",
    "AT": "a|au|aux",
    "LATER": "plus tard|de retard|tard",
    "EARLIER": "plus tot|d'avance|tot",
    "AFTER": "apres",
    "BEFORE": "avant",
    "WITH": "avec|en meme temps que|au meme moment que|au meme instant que|pile avec",
    "TOGETHER": "ensemble|en meme temps|simultanement|au meme moment|au meme instant",
    "IT": "elle|elles|ils|-la|-le|-les|celui-ci|celle-ci|ca",
    "FEW": "un peu|un peu plus|legerement|quelques|un poil|un petit peu|un chouia",
    "APART": "l'un de l'autre|l'une de l'autre",
    "SAMEAMOUNT": "autant|de meme|d'autant|la meme distance",
    "AXISX+": "le long de +x|le long de l'axe +x|selon +x|selon l'axe +x|sur l'axe +x|vers +x|en +x|+x",
    "AXISX-": "le long de -x|le long de l'axe -x|selon -x|selon l'axe -x|sur l'axe -x|vers -x|en -x|-x",
    "AXISY+": "le long de +y|le long de l'axe +y|selon +y|selon l'axe +y|sur l'axe +y|vers +y|en +y|+y",
    "AXISY-": "le long de -y|le long de l'axe -y|selon -y|selon l'axe -y|sur l'axe -y|vers -y|en -y|-y",
    "AXISZ+": "le long de +z|le long de l'axe +z|selon +z|selon l'axe +z|sur l'axe +z|vers +z|en +z|+z",
    "AXISZ-": "le long de -z|le long de l'axe -z|selon -z|selon l'axe -z|sur l'axe -z|vers -z|en -z|-z",
    "AXISX": "sur l'axe x|selon l'axe x|selon x|le long de x|le long de l'axe x|en x",
    "AXISY": "sur l'axe y|selon l'axe y|selon y|le long de y|le long de l'axe y|en y",
    "AXISZ": "sur l'axe z|selon l'axe z|selon z|le long de z|le long de l'axe z|en z",
    "BAD":
        "passe en|passez en|peindre|supprime|supprimez|supprimer|efface|effacez|enleve|enlevez|enlever|retire|retirez|retirer|achete|achetez|"
        "acheter|commande|commandez|loue|louez|peins|peignez|peindre|repeins|repeignez|colore|agrandis|agrandissez|agrandir|retrecis|reduis|"
        "reduisez|reduire|plus grand|plus grande|plus petit|plus petite|duplique|dupliquez|copie|copiez|ajoute|ajoutez|ajouter|cree|creez|"
        "construis|construisez|envoie un mail|partage|partagez|publie|publiez|imprime|imprimez|exporte|exportez|renomme|renommez|eteins|"
        "eteignez|allume|allumez|tamise|mute|deverrouille|verrouille|genere|generez|remplace|remplacez|coupe|coupez|arrete|arretez|double|"
        "doublez|rends|rendu|calcule|fabrique|reserve|filme-la|enregistre|telecharge|annule|baisse|augmente|plus fort|plus sombre|ouvre|ferme",
})  # fmt: skip
WORDS: Mapping[Locale, Mapping[str, str]] = {"en": _EN, "fr": _FR}
