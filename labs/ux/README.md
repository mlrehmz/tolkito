# E5 workspace comparison

## Responsibility

02.3–02.4 compare Editorial Studio, Precision Workspace and Living Room for a Short about the last bus in Casablanca. No production UI.

## Interface

Start the debate, steer Writer, locate the draft, inspect a change, resolve a conflict and recover after disconnect. Record independent success, assistance or failure for each task and direction.

## Dependencies

Local HTML, CSS and scripted browser interactions. No model or external services.

## State and privacy

Synthetic data only. Reset by reopening the study. Keep raw observations private.

## Verification

Run `npm run test:layer -- 02` for scope leaks, then `npm run check` and `npm test`. Manual E5 includes failure recovery and keyboard navigation.

## Change impact

Recheck room, editor, accessibility and recovery journeys.

## Run the study

Open [index.html](index.html) in a browser. Each design starts a fresh trial.
All names, lines, interruptions and connection changes are scripted. The
composer records a direction locally and stops the current output. It does
not interpret the instruction or generate a new script. Reloading discards
the trial. No microphone, login, model, external font or server is required.

## Review sheet

At laptop and narrow widths, record **independent**, **assisted** or **blocked**
for each row. Write down what happened before discussing a preference.

| Task                                                  | Editorial Studio | Precision Workspace | Living Room |
| ----------------------------------------------------- | ---------------- | ------------------- | ----------- |
| Begin a discussion and interrupt the Writer           |                  |                     |             |
| Redirect a participant while reading earlier messages |                  |                     |             |
| Locate the current script and explain a changed line  |                  |                     |             |
| Keep the newer opening and decide on the ending       |                  |                     |             |
| Recover after a connection failure                    |                  |                     |             |

Record viewport, input device, keyboard focus, reading position, contrast,
right-to-left text, reduced motion and any screen-reader issues. Note which
workspace and editing approach you prefer, and why. Keep completed sheets
private. Automated checks cannot provide a creator's assessment.

## Layout controls

Open Layout to toggle panels, adjust reading type and surface opacity, or restore defaults. Drag a divider or focus it and use arrow keys. The project panel moves above the workspace on compact screens and in Living Room. Phones switch between conversation and script using tabs. One reading panel stays available. Reloading or changing designs resets preferences.

## Replaceable boundaries

Classic scripts allow opening index.html directly from disk. scenario.js exposes createScenario() with history entries {speaker, text} and stream({onText, onEnd}) returning a cancel function. It knows nothing about markup or providers. room.js binds those events to the transcript, handles local study decisions and supplies panel elements to mountLayout. layout.js owns sizes, visibility, reading preferences and drag interactions. Its pure panelSizes function takes viewport measurements, visibility, theme and preferred dimensions and returns track sizes and orientation flags. Change theme tokens in studio.css without changing the scenario. The browser has no provider credentials or model transport.

Living Room is the initial layout. It leaves the full width for conversation and script below the project strip. Other themes remain available. For production, start with TypeScript and React for isolated panels and explicit state updates. Use native multiline controls per section with separate revision comparison to keep editing, keyboard navigation and mixed-direction input independent of theme.
