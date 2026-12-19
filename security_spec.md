# MyStudy 360 Firestore Security Specification (Phase 0)

## 1. Data Invariants
1. Every document under `/users/{userId}` and its subcollections belongs exclusively to `userId` (`request.auth.uid == userId` and `data.userId == request.auth.uid`).
2. Writes require an authenticated user with a verified email (`request.auth.token.email_verified == true`).
3. Path variables (`userId`, `plannerId`, `examId`, `subjectId`, `chapterId`, `lectureId`, `taskId`, `planDateId`, `recordId`, `testId`, `revisionId`, `historyId`, `noticeId`) must match `^[a-zA-Z0-9_\-]+$` and be at most 128 characters.
4. `userId` and `createdAt` are immutable on update; `createdAt` on create and `updatedAt` on create/update must equal `request.time`.
5. `taskHistory` is append-only (no update/delete by client except account reset/delete if desired, or immutable log entries).
6. List queries on subcollections enforce `resource.data.userId == request.auth.uid` and `/users` itself forbids `list` to prevent PII scraping.

## 2. Dirty Dozen Adversarial Payloads
1. Cross-user read on `/users/otherUser/planners/p1` -> PERMISSION_DENIED.
2. Cross-user write on `/users/otherUser/tasks/t1` -> PERMISSION_DENIED.
3. Unverified email write on `/users/uid1/planners/p1` -> PERMISSION_DENIED.
4. Shadow field injection (`isAdmin: true`, `ghostField: 1`) on planner create -> PERMISSION_DENIED.
5. Identity spoofing (`userId: "otherUser"` inside `/users/uid1/subjects/s1`) -> PERMISSION_DENIED.
6. Path variable poisoning (1,500-char ID or invalid chars `../bad`) -> PERMISSION_DENIED.
7. Oversized string DoS (title > 200 chars or notes > 2000 chars) -> PERMISSION_DENIED.
8. Client-spoofed `createdAt` timestamp not equal to `request.time` -> PERMISSION_DENIED.
9. Mutating immutable `createdAt` or `userId` on task update -> PERMISSION_DENIED.
10. Unbounded array injection (`preferredStudyDays` > 7 items or `auditHistory` > 50 items) -> PERMISSION_DENIED.
11. Blanket list on `/users` collection -> PERMISSION_DENIED.
12. Mutating append-only `/users/uid1/taskHistory/h1` -> PERMISSION_DENIED.
