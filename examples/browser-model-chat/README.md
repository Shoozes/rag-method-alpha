# Memory Chat

[Open the demo](https://shoozes.github.io/rag-method-alpha/model-chat/?memory=1)

Open **Memory** to explore the graph before loading the model. Drag to orbit, scroll or pinch to zoom, and choose **Fit** to restore the overview. Select a message to read it and follow one of its connections. **Trace links** follows a path automatically. Drag or press **Stop trace** to take over.

- Numbered nodes refer to original chat messages. Blue marks your messages and violet marks AI replies.
- Select a node to see which messages were sent as context, saved for a persona, or quoted in a summary. A sent source shows what the model received. It cannot establish what influenced the answer.
- Dotted gaps connect messages that are apart in the transcript. Related updates and shared words are text matches. Check the originals in chat.
- The graph shows at most 12 nodes at a time. Use **Overview** to choose a range of messages, or search for specific text. Switching pockets changes which memories are available. **Context** shows the actual request when available.

## Try a correction

1. Load the model in the local preview. Tell it “The copper cabinet has tag 314.” Ask for the tag.
2. Send “The pine cabinet has tag 458.” Then send “Correction, I changed the copper cabinet tag. It is now 602.”
3. Reload and load the model again. Ask for each cabinet’s current tag separately. Check for 602 on copper and 458 on pine. Ask for the original copper tag to find 314.
4. Search **Memory** for “602” and select your correction. **Earlier match** should lead back to the copper message. **Context** shows the exact text sent with a request. After a longer conversation, use **Compact now** when eligible, reload and ask again.

For a short factual answer, follow **Correction**, **Original** or **Your message** to the user message that supplied the value. A comparison can link both versions. These links also work after reload and for a pinned passage from this chat. The app checks short answers against the text sent to the model. It trims extra commentary or shows a **You wrote** excerpt when the answer fails that check.

## Try a handoff

1. Send “For the gallery opening, Val Lin is the host. The venue is Hall 8. The start time is 6 PM.”
2. Send “For the gallery rehearsal, the venue is Hall 4. The host is Jo Bell.”
3. Send “Correction for the gallery opening: the venue is now Atrium 3.”
4. Ask “Give me the current venue and host for the gallery opening.” Follow the numbers beside the facts. The venue should link to the correction and the host to the first message.
5. Ask “Who approved the budget for the gallery opening?” No approval was recorded.

Name the subject in each update. The app can check short named notes, including schedules, against the user messages sent to the model. It keeps unchanged fields when one detail changes. **From your messages** means the app extracted values directly because it could not verify the model’s wording. Missing or conflicting details can produce a partial answer or a request for more information.

Try another correction, “For the gallery opening, the venue is now Terrace 5.” Ask “What was the previous venue for the gallery opening?” and then “And before that?” Follow the links back to Atrium 3 and Hall 8. “And now?” returns to Terrace 5.

Short follow-ups use your recent messages to identify the subject and field. After comparing two events, “Who is hosting it?” may prompt you to clarify. Reply “I mean the gallery opening.” If the conversation has moved on, include both the subject and field in the question.

You can also write “The print workshop is in Pine Hall at 11 am. Léa Stone is hosting it.” Then send “Wait, the print workshop moved to Fern House. Same time though.” Ask “Where’s the print workshop and who’s hosting it?” Follow the venue link to the move and the host link to your first message. A simple “Got it” has no citation. You can still inspect its request in **Context**.

After changing topics, try “Back to the print workshop, who’s hosting it?” The chat can recognize some single-letter slips in a known multiword name or field. It keeps the original spelling in the linked message. If two names fit, reply with the full name.

Try “For the print workshop, the venue is either Loft A or Loft B.” The venue is now unconfirmed. The host stays the same. Send “Final correction: the print workshop moved to Loft B.” The venue link should point to this correction. Asking for the previous confirmed venue should take you back to Fern House.

For a batch of corrections, write each update on its own line and repeat the subject. Keep each line within 360 characters. The whole message can be longer. Try sending both lines together.

> For the gallery opening, the venue is now Hall 2.<br>
> For the gallery rehearsal, the venue is now Studio 5.

After the chat compacts, compare the venues and follow the numbers. Both point to the same message, with each answer checked against its own line. Reload the page and load the model again to continue. If the relevant lines cannot fit, the app can leave the answer unconfirmed. Keep qualifications with the fact they describe.

Now repeat “For the gallery opening, the venue is now Terrace 5.” Ask for the current venue, the previous venue, then “And before that?” The two Terrace 5 answers should link to different messages, with Hall 2 in between. You can follow those links again after another compaction and reload.

These checks depend on recognizable phrasing. Ambiguous subjects, implicit updates and open-ended questions can still produce unsupported details. **Sources sent at the time** lists other context the model received. Verify claims against the messages themselves.

The original chat stays in local browser storage. The app filters superseded exchanges and earlier formatted handoffs in the model input. The 2,048-token window allows up to 1,888 prompt tokens and 160 reply tokens.

## Run locally

Use a full Git clone with the `gh-pages` history available, Git and Node.js 22 or newer. The standalone chat has its own browser runtime. `stage.mjs` verifies each unchanged asset against the pinned public release, overlays the editable modules here and writes a fresh manifest. It does not download the model or rebuild Knowledge Atlas.

From the repository root, run the following commands. Choose a new directory for the output.

```sh
node --test examples/browser-model-chat/tests/graph.test.mjs examples/browser-model-chat/tests/recall.test.mjs
node examples/browser-model-chat/stage.mjs ../chat-preview
node --input-type=module -e "import { createStaticServer } from './modules/browser-rag-ts/scripts/static-server.mjs'; createStaticServer('../chat-preview').listen(4173, '127.0.0.1')"
```

Open [the local preview](http://127.0.0.1:4173/?memory=1). The repository server handles JavaScript modules and WebAssembly. Use **Load model** for a real browser inference check. Press Ctrl+C in the terminal to stop the server. The Node tests use the shipped retrieval core and a synthetic meter. They verify source selection, exact quotes, scope, persistence, graphs and limits without loading weights.
