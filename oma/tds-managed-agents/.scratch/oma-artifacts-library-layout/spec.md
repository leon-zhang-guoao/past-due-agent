# Artifacts Library: Stable Preview Layout and Session Groups

Category: enhancement
Status: ready-for-agent

## Problem Statement

When the Artifacts page has many Session groups, the left-hand results list can make the two-column workspace taller than the available viewing area. The right-hand preview grows along with it, making the preview harder to use and forcing the user to scroll the whole page instead of just the results.

## Solution

Keep the Artifacts results and preview inside a stable, viewport-aware workspace. The results column scrolls independently while the preview remains at the workspace height. Group artifacts by Session with collapsible groups: the most recent Session that has results is expanded by default, while older Sessions start collapsed. Users can expand more than one Session and use Preview or Download from any expanded group; selecting an artifact continues to show only that artifact in the single preview area.

## User Stories

1. As a workspace member, I want the Artifacts workspace to stay within the available page height, so that a long results list does not push the preview far down the page.
2. As a workspace member, I want the results list to scroll independently, so that I can browse older Sessions while the preview stays in place.
3. As a workspace member, I want the preview to keep a useful, stable height while results are loaded or expanded, so that I can inspect a result without the page layout shifting with list length.
4. As a workspace member, I want the newest Session containing results expanded by default, so that the most likely relevant artifacts are immediately available.
5. As a workspace member, I want older Session groups collapsed initially, so that a long history does not overwhelm the results area.
6. As a workspace member, I want to expand and collapse each Session group, so that I can control how much of the history is visible.
7. As a workspace member, I want to expand another Session without losing the state of an already expanded Session, so that I can browse across Sessions conveniently.
8. As a workspace member, I want Preview to update the single preview area for the selected artifact, so that only one result is previewed at a time.
9. As a workspace member, I want Download to remain available for artifacts in expanded groups, so that I can save results without opening a preview.
10. As a workspace member, I want searching and loading more results to keep the list usable, so that the layout and group controls continue to work as the result set changes.
11. As a workspace member on a narrow screen, I want the existing list-to-preview navigation to remain usable, so that the stable desktop layout does not make mobile browsing awkward.
12. As a keyboard or assistive-technology user, I want Session group controls to expose their expanded state and operate by keyboard, so that I can browse the library accessibly.

## Implementation Decisions

- Keep this as a Console-only change to the Artifacts library. No REST, SDK, storage, or authorization contract changes are required.
- Constrain the two-column workspace to the available viewport-aware height, accounting for the page header and view controls. Use the existing internal list scrolling and make the preview fill the workspace rather than sizing itself from list content.
- Preserve the single preview surface. The change does not introduce multiple previews, a resizable divider, a modal preview, or a separate preview route.
- Render each Session group as an independently collapsible section. Multiple groups may be expanded at once; expanding one does not automatically close another.
- On initial results, expand the Session whose artifact is newest by saved time in Saved Artifacts and by collection time in Recent Session outputs. Older groups start collapsed. If there are no result groups, none is expanded.
- For a search result set, apply the same default to the newest Session represented in the initial matching groups. Do not reset a user's explicit expansion choices when more results load or when list state updates.
- Keep Preview, Download, search, pagination, and Recent Session output actions available with their existing behavior inside expanded groups.
- Retain the current narrow-screen flow where the user moves between the results list and the selected preview.

## Testing Decisions

- Test user-visible behavior at the existing Artifacts page Console interaction boundary. Good tests render the page with representative Saved Artifacts and Recent Session output data, then assert accessible group state, which group is initially expanded, independent expansion, Preview selection, Download availability, and stable workspace/list scrolling constraints.
- Keep assertions on observable behavior and accessible semantics rather than React state or specific class composition. Where layout classes are necessary to establish a CSS constraint in this component-level environment, assert the smallest public DOM contract possible; verify visual sizing in the real Console page when feasible during implementation.
- Test the modules that render and compose the Artifacts list, groups, and preview workspace. No service or API tests are needed because the data contract is unchanged.
- Prior art is the existing Artifacts page interaction coverage for grouping, searching, downloads, and Recent Session output actions.

## Out of Scope

- Changes to Artifact APIs, SDKs, storage, retention, or authorization.
- Resizable columns, multiple simultaneous previews, or changing preview delivery/security behavior.
- Replacing Session grouping with pagination or a separate page/drawer workflow.
- Cloudflare parity or changes outside the Console.

## Further Notes

- The current Saved Artifacts endpoint orders results by creation time descending, and Recent Session outputs are sorted by collection time descending. Group defaulting should be based on the newest artifact represented in the result set, not a Session title or an assumed static Session ordering.
- The user's intended desktop behavior is a fixed-height two-column workspace with a scrolling left list and a stable right preview. Session groups are independently collapsible, with the newest result group expanded by default.
