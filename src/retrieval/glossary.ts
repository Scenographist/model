// Words that mean nearly the same to somebody who asks about this product. Each
// line is one idea, and a word may be in several. They were chosen from the words
// that the product's own names use, so that a question in plain words can find
// code that calls the thing something else. Nothing here names a file or symbol.
export const IDEAS: readonly (readonly string[])[] = `
login signin session authenticate auth authentication
logout signout session revoke
account user member customer person people
password secret credential key token
permission access grant allow scope role privilege
admin administrator operator
expire expired expiry ttl outdated lapsed stale old
cookie session browser
link url address href
share shared public publish
payment pay billing charge checkout stripe invoice purchase
subscription plan tier membership package
money cost price amount fee expensive credit
credits balance ledger quota usage allowance
refund reversal unbilled
notification webhook event callback
signature sign hmac verify authentic
clock time timestamp skew
job task work queue background
poll alarm schedule retry reschedule check
cancel abort stop
fail error failure broken reject refuse
reject refuse deny disallow invalid
duplicate twice repeated idempotent idempotency
simultaneous concurrent same parallel race lock conflict
save store persist write commit
load read open fetch get
delete remove erase drop discard
create make add new insert produce
change edit update modify alter mutate operation ops patch
undo revert restore reverse rollback
version revision history
order sequence sort serialize
legal valid validate correct check allowed
wrong invalid bad malformed
missing absent nonexistent
parent child hierarchy tree nested ancestor
document scene design
scene set project
set stage scene production
item object thing piece element
object prop furniture asset model
duplicate copy clone
hidden visible shown
floor footprint area ground plan
overlap intersect union stacked
collide collision solid blocked wall
wall partition barrier blocker
walk move character player capsule step
tunnel through sweep penetrate
door opening window hole
size dimension width height depth length extent
measure measurement distance length
distance far away range throw near
large big maximum max limit cap most
small minimum min least
close near clearance gap
angle rotation orientation bearing direction azimuth yaw turn
rotate rotation turn spin quaternion euler
tilt pitch slope
position location place placement coordinate
axis axes handedness convention
matrix transform placement
round precision tolerance decimal
unit metre meter millimetre metric imperial feet inch
convert conversion transform translate
light lamp fixture luminaire lighting
brightness intensity dim level dimmer
colour color palette tint
truss bar pipe rig hang hung
rig lighting fixture mvr
sun daylight solar sunlight
shadow shade daylight
picture image photo render frame
picture frame aspect screen
sensor chip gate filmback
lens focal optics camera
view fov angle camera frustum
zoom focal lens
shot camera frame take
projector projection av beam
screen display surface led
speaker sound audio loudspeaker acoustic
loud quiet volume gain level attenuation decibel
listener ear hear audience
music track audio clip
timeline playback playhead transport track
scrub seek jump rewind
play playback run start
pause hold stop
cue moment event marker
animate animation keyframe motion track
interpolate blend fade ease sample
note comment annotation pin review
approve approval signoff accept review
client reviewer customer guest
download export package bundle zip
unpack extract unzip zip entry
folder path directory filename
file document artifact output
receive recipient receiver importer handoff
autocad dxf drawing cad
drawing plan sheet pdf section elevation
building ifc bim architecture
bim ifc revit storey
unreal unity godot engine game
engine game unreal
usd usda previs
glb gltf mesh model
invisible proxy collision hidden
gaussian splat scan reconstruction capture
mesh geometry triangle face polygon
outline polygon contour boundary shape
inside contain within
corner vertex vertices point
line segment edge
trust trusted exact authoritative verified
approximate estimate estimated rough proxy fidelity
label name title tag layer
layer category class group
supplier provider vendor external outside service
service provider api
generate generation generated ai create
prompt text description brief
script screenplay breakdown
assistant ai chat agent tool
tool mcp command function
wait pending waiting
finish done complete ready completed finished
progress status state
slow late timeout deadline
live realtime presence websocket socket broadcast
connect connection session join
people users members collaborators presence
send dispatch deliver emit post
receive accept consume handle ingest
upload import ingest
size bytes weight
encode decode serialize parse
parse read decode interpret
safe secure sanitize escape protect
attack leak malicious untrusted steal
encrypt hash digest sha256 plaintext
fingerprint hash digest checksum
private internal local localhost
network host url internet request
table database migration sql schema
column field attribute property
record row entry
index lookup search find
log audit trail trace
count number total sum
total sum overall
average mean score
compare diff difference
recommend suggest propose suggestion
alternative variant option candidate
rank score rating best
requirement rule constraint
constraint limit rule restriction
conflict clash contradiction disagree
warn warning notice alert
report summary receipt evidence
proof evidence receipt
source origin provenance
licence license rights
seat audience sightline chair
sight sightline view visible see
obstruct block blocked occlude
accessibility access wheelchair
exit egress evacuation
fire flame safety
electrical power watt load circuit
load weight mass capacity
material texture surface finish
texture map image
lod detail simplify level
stairs ramp step platform
gravity fall physics drop
headset xr vr ar immersive
phone mobile device
print paper scale sheet
scale ratio proportion
schedule list table csv spreadsheet
spreadsheet csv export
quantity count amount
email mail message
message notification chat
default fallback otherwise
fallback default unknown unrecognised
unknown unrecognised unrecognized unsupported
clean cleanup purge retention
keep retain hold
temporary ephemeral transient draft
draft unpublished proposal
freeze frozen immutable lock
owner ownership owned belong
workspace team organisation organization
calculate compute derive work determine
choose select pick decide
pick select hit click
describe summary explain represent
combine merge join union
divide split separate
belong owner part
random seed deterministic
repeat loop cycle
allowed permitted valid
`.trim().split("\n").map((line) => line.split(" "));

/** Words of ordinary speech that carry no subject. A question may use them although no source does. */
export const EVERYDAY_WORDS: readonly string[] = `
me us he she him her his hers yours mine ours somebody someone anybody anyone nobody everyone everybody something anything nothing everything
thing stuff lot bit few several many much more most less least very really quite just only even also too again already always never ever often
sometimes usually maybe perhaps probably actually simply suddenly immediately eventually finally later earlier soon ago yesterday today tomorrow
day week month year hour minute ages although though however because since unless until during despite instead otherwise whether either neither
both each every another such same own else please help tell show explain describe know think believe seem look want need try tried happen keep kept
let make made give gave given put take took taken go goes went gone come came say said ask mean turn work start use find found see saw seen did done
being been forward back up down out off over under away along around across against between among through throughout onto upon within without
inside outside near next last first second third half halfway once left right new old big small long short high low good bad well better best worse
worst able unable possible impossible exactly almost nearly about enough press click hit pick sit stand hold held leftover handful office guy folks
boss person colleague twenty thirty ten dozen hundred fourth fifth
`.trim().split(/\s+/);
