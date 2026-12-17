# Changelog

Notable releases of Skydive. Earlier development notes are condensed; the source and verification records remain in the repository.

## 1.2.0 — Fluid motion & docking rebuild

- Fixed the abrupt 400→620px window jump. The widget now uses one stable 620px stage; the mark stays on its screen anchor while the typing bar blooms.
- Added a lively mark plip: squash, lift, settle and soft blue ripple rings.
- Rebuilt the typing bar reveal as a glass waterdrop stretching through an animated `clip-path`, with controls fading in after the rim has opened. Closing retracts along the same surface.
- Unified the dropdown's expansion curve with the typing bar.
- Snapping now chooses the nearest real dock anchor instead of fixed quarter-screen cutoffs. Native window motion and stage-relative CSS motion share a 340ms cubic-out curve, producing one continuous glide; dragging streams live layout so the mark tracks the cursor even after edge clamping.
- README redesigned with real-capture demo GIFs and MP4 clips.

## 1.1.1 — Idle error-ring fix

- Opening on a restored conversation no longer shows the red “Something went wrong” ring because of a historical failed tool or old interrupted turn.
- Connection and history-switch snapshots clear transient error state; normal turn completion settles tool errors. Real live failures and interruptions still show red, and failed tool cards stay visible in history.

## 1.1.0 — One Skydive namespace

- Replaced remaining legacy orb-branded package names, plugin IDs, services, functions, asset variables, tests and current documentation with Skydive identifiers.
- Renamed persisted profile data to `skydive-*.json` and migrated the active profile in place with content preserved.
- Replaced the legacy default Mesh URL with the project placeholder `https://mesh.skydive.example`; configure a real endpoint through `defaultServer` or `DSH_SKYDIVE_DEFAULT_MESH_SERVER`.
- Upstream attribution and MIT / third-party notices remain unchanged.

## 1.0.10 — Full-access flow

- In the full-access preset, official approval-intent cards from Computer Use are answered automatically for the current session. Ordinary questions still reach the user.

## 1.0.1 — Voice that holds a conversation

- Added deterministic filtering for spoken backchannels, noise and media hallucinations, plus filler stripping and duplicate suppression.
- Added explicit stop, correction and soft-queue routing. Busy-time additions queue without interrupting the active turn and merge into one next prompt.

## 1.0.0 — Speed & long sessions

- Inherited reasoning defaults to a faster low effort; explicitly chosen Skydive models stay untouched.
- Added automatic long-session refresh with history preserved, earlier official compaction and a faster CUA playbook.
- Added `sky_batch` for safe preview/run batch form filling through official Computer Use.

## 0.9.x — Circle-to-Ask & official Computer Use visuals

- `Alt` circle-to-ask captures a screen region together with the next spoken or typed instruction.
- Added guided annotations, mouse click-through over transparent areas, and a vector glass-whale mark.
- Moved target-window borders and virtual pointer to the official Computer Use animation layer.
