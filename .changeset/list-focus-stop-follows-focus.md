---
'@astryxdesign/core': patch
---

[fix] A roving tab stop (Toolbar, ButtonGroup, Pagination, AvatarGroup, TabList, TopNavMenu, `useListFocus` with `hasRovingTabIndex`) now moves to the item a click or script focuses, so Tab and Shift+Tab leave the group from there instead of stopping at the item that held the stop before. A group whose stop follows its own state, such as SegmentedControl's checked item, keeps that rule.

@marie-lucas
