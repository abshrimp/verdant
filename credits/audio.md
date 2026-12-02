# Audio

Unless noted below (footsteps and the enemy-notice cue from 効果音ラボ, battle and boss music from ユーフルカ,
the game-over jingle from Howling-Indicator),
the music and sound effects come from the Superpowers asset packs by Pixel-boy
(Sparklin Labs), released under **CC0 1.0 Universal** (public domain dedication):
https://github.com/sparklinlabs/superpowers-asset-packs (LICENSE.txt: CC0 1.0).
Attribution is not required; it is kept here for provenance.

Files were trimmed of leading/trailing silence, loudness-normalised and
re-encoded to MP3 (music 128 kb/s stereo, effects 96 kb/s mono) so every
browser, including iOS Safari, can decode them.

| File in `public/audio/` | Source file in the repository |
| --- | --- |
| `music/field.mp3` | `medieval-fantasy/music/theme-2.ogg` |
| `music/forest-ambience.mp3` | `medieval-fantasy/sounds/forest-ambience.wav` |
| `sfx/swing-1.mp3` | `medieval-fantasy/sounds/woosh-1.wav` |
| `sfx/swing-2.mp3` | `medieval-fantasy/sounds/woosh-2.wav` |
| `sfx/swing-3.mp3` | `western-fps-2d/sounds/woosh-3.ogg` |
| `sfx/hit-1.mp3` | `prehistoric-platformer/sound/hit-1.wav` + synthesized layers (`tools/make-sfx.py`) |
| `sfx/hit-2.mp3` | `prehistoric-platformer/sound/hit-2.wav` + synthesized layers (`tools/make-sfx.py`) |
| `sfx/hit-heavy.mp3` | `prehistoric-platformer/sound/hit-1.wav`, `western-fps-2d/sounds/impact-1.ogg`, `top-down-shooter/sounds/explosion-1.wav` + synthesized layers (`tools/make-sfx.py`) |
| `sfx/hurt.mp3` | `western-fps-2d/sounds/impact-2.ogg` |
| `sfx/kill.mp3` | `ninja-adventure/sounds/kill.ogg` |
| `sfx/alert.mp3` | `ninja-adventure/sounds/alert.ogg` |
| `sfx/slam.mp3` | `top-down-shooter/sounds/explosion-1.wav` |
| `sfx/roar-1.mp3` | `medieval-fantasy/sounds/monster-1.wav` |
| `sfx/roar-2.mp3` | `medieval-fantasy/sounds/monster-2.wav` |
| `sfx/levelup.mp3` | `ninja-adventure/sounds/power-up.ogg` |

The slime defeat sound, made with ffmpeg in this project
and released under the same CC0 terms: a synthesized low pitch-sweep thump (soft-clipped), filtered
noise, and the CC0 sources `prehistoric-platformer/sound/hit-2.wav` (pitched down, low-passed) and
`top-down-shooter/sounds/explosion-1.wav` (pitched down, low-passed).

| File | Character | Layers |
| --- | --- | --- |
| `sfx/squash-thud.mp3` | heavy, dull thud | thump + low boom + wet hit |

The defeat burst is layered in this project with ffmpeg (also CC0).
`sfx/defeat-burst.mp3` (played with every defeat) combines a noise burst, a short three-note sparkle and the
pitched-down CC0 explosion.

### Footsteps and combat effects made in this project (CC0)

`tools/make-sfx.py` synthesises these with numpy/scipy and, where noted, layers the CC0 Superpowers sources above
(run: `python tools/make-sfx.py <superpowers-asset-packs checkout> public/audio/sfx`).

| Files | Made from |
| --- | --- |
| `sfx/hit-1.mp3`, `sfx/hit-2.mp3`, `sfx/hit-heavy.mp3` | sharp transient, pitch-dropping thump, bright smack and crack, short cutting hiss, over the CC0 hit recordings (heavy adds impact-1 and a low boom) |
| `sfx/roar-1.mp3`, `sfx/roar-2.mp3` | monster-1/2 pitched down, doubled, saturated, with rumble and echo |
| `sfx/slam.mp3` | sub sweep + pitched-down explosion-1 + crunch and debris |
| `sfx/alert.mp3` | synthesized rising warning tone with a metallic shimmer |
| `sfx/hurt.mp3` | low thump + crack + impact-2 |
| `sfx/levelup.mp3` | power-up + five-note arpeggio with an echo |

To replace a track, drop a new file with the same name into `public/audio/`.

## Footsteps and enemy-notice cue: 効果音ラボ

Single steps cut from three recordings by [効果音ラボ](https://soundeffect-lab.info/)
(sound category 生活 → 歩く（足音））, trimmed, faded and level-matched in this project.
The enemy-notice cue is also from 効果音ラボ, trimmed to its first 0.56 s.
These files are not CC0 and are not covered by the project's MIT licence; see
[効果音ラボ's terms](https://soundeffect-lab.info/agreement/).

| Files | Source |
| --- | --- |
| `sfx/step-grass-1.mp3`, `sfx/step-grass-2.mp3`, `sfx/step-grass-3.mp3`, `sfx/step-grass-4.mp3`, `sfx/step-grass-5.mp3`, `sfx/step-grass-6.mp3` | 草むらを歩く |
| `sfx/step-sand-1.mp3`, `sfx/step-sand-2.mp3`, `sfx/step-sand-3.mp3`, `sfx/step-sand-4.mp3`, `sfx/step-sand-5.mp3`, `sfx/step-sand-6.mp3` | 砂の上を歩く |
| `sfx/step-water-1.mp3`, `sfx/step-water-2.mp3`, `sfx/step-water-3.mp3`, `sfx/step-water-4.mp3` | 水に浸かりながら歩く |
| `sfx/notice.mp3` | enemy-notice cue |

## Battle and boss music: ユーフルカ

Music by [ユーフルカ](https://youfulca.com/) (作・編曲 ユーフルカ). Not CC0 and not covered by
the project's MIT licence; see [ユーフルカ's terms](https://youfulca.com/kiyaku_jp/).
The loop versions are used, converted to MP3; the game loops them at the tracks'
LOOPSTART/LOOPLENGTH points.

| Files | Track |
| --- | --- |
| `music/battle.mp3` | 【通常戦闘】Grim Determination (loop version) |
| `music/boss.mp3` | 【ボス戦】Furious Battle (loop version, synth lead) |

## Game-over jingle: Howling-Indicator

`sfx/defeat.mp3` is ゲームオーバー8bit (`gameover2_8bit.mp3`) by
[Howling-Indicator](https://howlingindicator.net/) (© Howling-Indicator), used unchanged. Not CC0 and not
covered by the project's MIT licence; see [Howling-Indicator's terms](https://howlingindicator.net/tos/).
