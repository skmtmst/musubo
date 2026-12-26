import type { ActorBody } from './actor-body'
import * as calm from './calm-moves'
import type { Move, MoveName } from './move-choice'
import * as tumble from './tumble-moves'
import * as walk from './walk-moves'

export const MOVES: Readonly<Record<MoveName, (actor: ActorBody) => Move>> = {
  still: calm.still,
  look: calm.look,
  yawn: calm.yawn,
  doze: calm.doze,
  stretch: calm.stretch,
  hum: calm.hum,
  scratch: calm.scratch,
  sneeze: calm.sneeze,
  spin: calm.spin,
  hop: calm.hop,
  sit: calm.sit,
  niyari: calm.niyari,
  proud: calm.proud,
  dodge: calm.dodge,
  wave: calm.wave,
  think: calm.think,
  solved: calm.solved,
  trouble: calm.trouble,
  laugh: tumble.laugh,
  zukko: tumble.zukko,
  koro: tumble.koro,
  rollin: tumble.rollin,
  travel: walk.travel,
  come: walk.come,
  awate: walk.awate,
  nozoki: walk.nozoki,
}
