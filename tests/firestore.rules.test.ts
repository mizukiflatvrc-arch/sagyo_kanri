import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  assertFails,
  assertSucceeds,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import {
  deleteField,
  deleteDoc,
  doc,
  getDoc,
  serverTimestamp,
  setDoc,
  Timestamp,
  writeBatch,
  type DocumentData,
} from "firebase/firestore";
import { afterAll, afterEach, beforeAll, describe, it } from "vitest";

const PROJECT_ID = "demo-library-work-log-rules";
const RULES_SOURCE = readFileSync(
  resolve(process.cwd(), "firestore.rules"),
  "utf8",
);
const OWNER_UID = "owner-user";
const OTHER_UID = "other-user";

const TEST_DOCUMENT = {
  createdAt: "2026-07-23T00:00:00.000Z",
  value: "rules-test",
};

function validLibraryDocument(userId: string) {
  return {
    userId,
    name: "中央図書館",
    googleMapsUrl: "https://maps.google.com/example",
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function validActiveSessionDocument(userId: string) {
  return {
    userId,
    enteredAt: serverTimestamp(),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function validSessionDocument(userId: string) {
  return {
    userId,
    libraryId: "library-1",
    enteredAt: Timestamp.fromDate(new Date("2026-07-23T00:00:00.000Z")),
    exitedAt: Timestamp.fromDate(new Date("2026-07-23T02:00:00.000Z")),
    stayMinutes: 120,
    actualWorkMinutes: 80,
    concentrationScore: 6,
    anxietyScore: 4,
    fatigueScore: 5,
    selfCriticismScore: 2,
    plannedTaskCreated: true,
    plannedTaskText: "資料を読む",
    actualTaskText: "資料を読んだ",
    completionStatus: "mostly_on_schedule",
    nextDayReaction: "pending",
    nextDayNote: "",
    note: "集中できた",
    version: 1,
    deleting: false,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  };
}

function validRevisionDocument(
  sessionId: string,
  version: number,
  snapshot: DocumentData,
  changedFields: string[] = ["note"],
) {
  return {
    sessionId,
    version,
    snapshot,
    changedAt: serverTimestamp(),
    changedFields,
  };
}

let testEnvironment: RulesTestEnvironment;

function protectedDocumentPaths(uid: string) {
  return [
    `users/${uid}/libraries/library-1`,
    `users/${uid}/activeSession/current`,
    `users/${uid}/sessions/session-1`,
    `users/${uid}/sessions/session-1/revisions/1`,
  ] as const;
}

async function seedDocument(path: string) {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    await setDoc(doc(context.firestore(), path), TEST_DOCUMENT);
  });
}

async function seedProtectedDocuments(uid: string) {
  await testEnvironment.withSecurityRulesDisabled(async (context) => {
    const firestore = context.firestore();
    await setDoc(
      doc(firestore, `users/${uid}/libraries/library-1`),
      validLibraryDocument(uid),
    );
    await setDoc(
      doc(firestore, `users/${uid}/activeSession/current`),
      validActiveSessionDocument(uid),
    );
    const sessionReference = doc(
      firestore,
      `users/${uid}/sessions/session-1`,
    );
    await setDoc(
      sessionReference,
      validSessionDocument(uid),
    );
    const sessionSnapshot = await getDoc(sessionReference);
    await setDoc(
      doc(
        firestore,
        `users/${uid}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument(
        "session-1",
        1,
        sessionSnapshot.data() ?? {},
      ),
    );
  });
}

async function assertProtectedWritesFail(
  firestore: ReturnType<RulesTestContext["firestore"]>,
  targetUid: string,
) {
  await assertFails(
    setDoc(
      doc(firestore, `users/${targetUid}/libraries/library-new`),
      validLibraryDocument(targetUid),
    ),
  );
  await assertFails(
    setDoc(
      doc(firestore, `users/${targetUid}/sessions/session-new`),
      validSessionDocument(targetUid),
    ),
  );
  await assertFails(
    setDoc(
      doc(firestore, `users/${targetUid}/activeSession/current`),
      validActiveSessionDocument(targetUid),
    ),
  );
  await assertFails(
    deleteDoc(
      doc(firestore, `users/${targetUid}/activeSession/current`),
    ),
  );

  const revisionBatch = writeBatch(firestore);
  revisionBatch.set(
    doc(
      firestore,
      `users/${targetUid}/sessions/session-1/revisions/forbidden`,
    ),
    TEST_DOCUMENT,
  );
  revisionBatch.update(
    doc(firestore, `users/${targetUid}/sessions/session-1`),
    { version: 2, updatedAt: serverTimestamp() },
  );
  await assertFails(revisionBatch.commit());
}

describe("Firestore security rules", () => {
  it("運営者のAI停止設定は一般ユーザーも未認証ユーザーも読み書きできない", async () => {
    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), "config/reportSummary"), { enabled: true });
    });
    for (const context of [testEnvironment.authenticatedContext(OWNER_UID), testEnvironment.unauthenticatedContext()]) {
      const ref = doc(context.firestore(), "config/reportSummary");
      await assertFails(getDoc(ref));
      await assertFails(setDoc(ref, { enabled: true }));
      await assertFails(deleteDoc(ref));
    }
  });
  beforeAll(async () => {
    const emulatorAddress =
      process.env.FIRESTORE_EMULATOR_HOST ?? "127.0.0.1:8080";
    const separatorIndex = emulatorAddress.lastIndexOf(":");
    const host = emulatorAddress.slice(0, separatorIndex);
    const port = Number(emulatorAddress.slice(separatorIndex + 1));

    testEnvironment = await initializeTestEnvironment({
      projectId: PROJECT_ID,
      firestore: {
        host,
        port,
        rules: RULES_SOURCE,
      },
    });
  });

  afterEach(async () => {
    await testEnvironment.clearFirestore();
  });

  afterAll(async () => {
    await testEnvironment.cleanup();
  });

  it.each([
    [false, "", "not_planned", true],
    [true, "仕様書を書く", "on_schedule", true],
    [true, "仕様書を書く", "mostly_on_schedule", true],
    [true, "仕様書を書く", "off_schedule", true],
    [false, "", "on_schedule", false],
    [true, "仕様書を書く", "not_planned", false],
    [true, "", "on_schedule", false],
    [true, "   ", "on_schedule", false],
    [true, "\t\n　", "on_schedule", false],
    [true, "\uFEFF\u00A0\u1680\u2000\u200A\u2028\u2029\u202F\u205F", "on_schedule", false],
    [true, "仕様書を書く\nレビューする", "on_schedule", true],
    [false, "仕様書を書く", "not_planned", false],
  ])("新規予定状態 (%s, %j, %s) の許可=%s", async (plannedTaskCreated, plannedTaskText, completionStatus, allowed) => {
    const firestore = testEnvironment.authenticatedContext(OWNER_UID).firestore();
    await setDoc(doc(firestore, `users/${OWNER_UID}/libraries/library-1`), validLibraryDocument(OWNER_UID));
    const write = setDoc(doc(firestore, `users/${OWNER_UID}/sessions/plan`), {
      ...validSessionDocument(OWNER_UID), plannedTaskCreated, plannedTaskText, completionStatus,
    });
    await (allowed ? assertSucceeds(write) : assertFails(write));
  });

  it.each([true, false])("旧形式の予定情報 (%s, 空文字, on_schedule) を維持して通常編集・翌日反応・revisionを保存できる", async (plannedTaskCreated) => {
    const firestore = testEnvironment.authenticatedContext(OWNER_UID).firestore();
    const path = `users/${OWNER_UID}/sessions/legacy-plan`;
    const reference = doc(firestore, path);
    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await setDoc(doc(context.firestore(), `users/${OWNER_UID}/libraries/library-1`), validLibraryDocument(OWNER_UID));
      await setDoc(doc(context.firestore(), path), {
        ...validSessionDocument(OWNER_UID), plannedTaskCreated, plannedTaskText: "", completionStatus: "on_schedule",
      });
    });
    const updates = [
      { actualTaskText: "実装した", concentrationScore: 8, note: "通常編集" },
      { nextDayReaction: "mild", nextDayNote: "翌日メモ" },
    ];
    for (const updatesForStep of updates) {
      const before = (await getDoc(reference)).data() ?? {};
      const batch = writeBatch(firestore);
      batch.set(doc(firestore, `${path}/revisions/${before.version}`), validRevisionDocument(
        "legacy-plan", before.version, before, Object.keys(updatesForStep),
      ));
      batch.update(reference, { ...updatesForStep, version: before.version + 1, updatedAt: serverTimestamp() });
      await assertSucceeds(batch.commit());
    }
  });

  it.each([
    ["矛盾する予定変更", { plannedTaskCreated: false }, ["plannedTaskCreated"], false],
    ["予定なしへの変更", { plannedTaskCreated: false, plannedTaskText: "", completionStatus: "not_planned" }, ["plannedTaskCreated", "plannedTaskText", "completionStatus"], true],
    ["変更していない予定項目を含む履歴", { note: "メモ変更" }, ["note", "plannedTaskCreated"], false],
  ] as const)("%sを検証する", async (_label, update, fields, allowed) => {
    const firestore = testEnvironment.authenticatedContext(OWNER_UID).firestore();
    const path = `users/${OWNER_UID}/sessions/plan-edit`;
    const reference = doc(firestore, path);
    await setDoc(doc(firestore, `users/${OWNER_UID}/libraries/library-1`), validLibraryDocument(OWNER_UID));
    await setDoc(reference, validSessionDocument(OWNER_UID));
    const before = (await getDoc(reference)).data() ?? {};
    const batch = writeBatch(firestore);
    batch.set(doc(firestore, `${path}/revisions/1`), validRevisionDocument("plan-edit", 1, before, [...fields]));
    batch.update(reference, { ...update, version: 2, updatedAt: serverTimestamp() });
    await (allowed ? assertSucceeds(batch.commit()) : assertFails(batch.commit()));
  });

  it("未認証ユーザーの読み書きを拒否する", async () => {
    const firestore = testEnvironment.unauthenticatedContext().firestore();
    await seedProtectedDocuments(OWNER_UID);

    for (const path of protectedDocumentPaths(OWNER_UID)) {
      const reference = doc(firestore, path);

      await assertFails(getDoc(reference));
    }
    await assertProtectedWritesFail(firestore, OWNER_UID);
  });

  it("認証済みユーザーでも他人のパスへの読み書きを拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    await seedProtectedDocuments(OTHER_UID);

    for (const path of protectedDocumentPaths(OTHER_UID)) {
      const reference = doc(firestore, path);

      await assertFails(getDoc(reference));
    }
    await assertProtectedWritesFail(firestore, OTHER_UID);
  });

  it("本人だけがactiveSession/currentを作成・参照・退出開始・削除できる", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(
      firestore,
      `users/${OWNER_UID}/activeSession/current`,
    );

    await assertSucceeds(
      setDoc(reference, validActiveSessionDocument(OWNER_UID)),
    );
    await assertSucceeds(getDoc(reference));
    await assertSucceeds(
      setDoc(
        reference,
        {
          exitStartedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertSucceeds(deleteDoc(reference));
  });

  it("activeSessionはcurrent以外のドキュメントIDを拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(
      firestore,
      `users/${OWNER_UID}/activeSession/not-current`,
    );
    await seedDocument(reference.path);

    await assertFails(getDoc(reference));
    await assertFails(
      setDoc(reference, validActiveSessionDocument(OWNER_UID)),
    );
    await assertFails(deleteDoc(reference));
  });

  it("activeSessionは所有者・キー・Timestamp・作成時刻を検証する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(
      firestore,
      `users/${OWNER_UID}/activeSession/current`,
    );
    const active = validActiveSessionDocument(OWNER_UID);
    const withoutEnteredAt: Record<string, unknown> = { ...active };
    delete withoutEnteredAt.enteredAt;

    await assertFails(setDoc(reference, withoutEnteredAt));
    await assertFails(
      setDoc(reference, {
        ...active,
        userId: OTHER_UID,
      }),
    );
    await assertFails(
      setDoc(reference, {
        ...active,
        unexpected: true,
      }),
    );
    await assertFails(
      setDoc(reference, {
        ...active,
        enteredAt: "2026-07-23T00:00:00.000Z",
      }),
    );
    await assertFails(
      setDoc(reference, {
        ...active,
        createdAt: 1,
      }),
    );
    await assertFails(
      setDoc(reference, {
        ...active,
        updatedAt: null,
      }),
    );
    await assertFails(
      setDoc(reference, {
        ...active,
        enteredAt: Timestamp.fromDate(
          new Date("2026-07-23T00:00:00.000Z"),
        ),
      }),
    );
    await assertFails(
      setDoc(reference, {
        ...active,
        exitStartedAt: serverTimestamp(),
      }),
    );
  });

  it("exitStartedAtはTimestampで一度だけ追加でき、上書きできない", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(
      firestore,
      `users/${OWNER_UID}/activeSession/current`,
    );

    await assertSucceeds(
      setDoc(reference, validActiveSessionDocument(OWNER_UID)),
    );
    await assertFails(
      setDoc(
        reference,
        {
          exitStartedAt: "2026-07-23T02:00:00.000Z",
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertSucceeds(
      setDoc(
        reference,
        {
          exitStartedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertFails(
      setDoc(
        reference,
        {
          exitStartedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
  });

  it("認証済みの本人は libraries、sessions、revisions を利用できる", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );
    const revisionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1/revisions/1`,
    );

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(getDoc(libraryReference));

    await assertSucceeds(
      setDoc(sessionReference, validSessionDocument(OWNER_UID)),
    );
    await assertSucceeds(getDoc(sessionReference));
    const sessionBeforeUpdate = await getDoc(sessionReference);
    const revisionBatch = writeBatch(firestore);
    revisionBatch.set(
      revisionReference,
      validRevisionDocument(
        "session-1",
        1,
        sessionBeforeUpdate.data() ?? {},
      ),
    );
    revisionBatch.update(sessionReference, {
      note: "更新後のメモ",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(revisionBatch.commit());
    await assertSucceeds(getDoc(revisionReference));

    // Revisions are immutable, and the parent must enter deletion mode before
    // either the snapshots or the parent itself can be removed.
    await assertFails(setDoc(revisionReference, { value: "tampered" }));
    await assertFails(deleteDoc(revisionReference));
    await assertFails(deleteDoc(sessionReference));

    await assertSucceeds(
      setDoc(
        sessionReference,
        { deleting: true, updatedAt: serverTimestamp() },
        { merge: true },
      ),
    );
    await assertFails(
      setDoc(sessionReference, { value: "changed" }, { merge: true }),
    );
    await assertFails(
      setDoc(
        doc(
          firestore,
          `users/${OWNER_UID}/sessions/session-1/revisions/2`,
        ),
        TEST_DOCUMENT,
      ),
    );
    await assertSucceeds(deleteDoc(revisionReference));
    await assertSucceeds(deleteDoc(sessionReference));
    await assertFails(deleteDoc(libraryReference));
    await assertSucceeds(
      setDoc(
        libraryReference,
        {
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
  });

  it("actualWorkMinutesは省略でき、存在する場合は整数の範囲を検証する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const withoutActualWork: Record<string, unknown> = {
      ...validSessionDocument(OWNER_UID),
      selfCriticismMinutes: 30,
    };
    delete withoutActualWork.actualWorkMinutes;

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/without-actual-work`),
        withoutActualWork,
      ),
    );
    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/null-actual-work`),
        {
          ...validSessionDocument(OWNER_UID),
          actualWorkMinutes: null,
        },
      ),
    );
    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/negative-actual-work`),
        {
          ...validSessionDocument(OWNER_UID),
          actualWorkMinutes: -1,
        },
      ),
    );
    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/too-long-actual-work`),
        {
          ...validSessionDocument(OWNER_UID),
          actualWorkMinutes: 121,
        },
      ),
    );
    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/invalid-self-criticism`),
        {
          ...withoutActualWork,
          selfCriticismMinutes: 121,
        },
      ),
    );
    await assertSucceeds(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/not-planned-session`),
        {
          ...validSessionDocument(OWNER_UID),
          completionStatus: "not_planned",
          plannedTaskCreated: false,
          plannedTaskText: "",
        },
      ),
    );
    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/invalid-completion-status`),
        {
          ...validSessionDocument(OWNER_UID),
          completionStatus: "invalid_status",
        },
      ),
    );
  });

  it("既存の実作業時間と自己否定時間は更新時に同値で保持する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(sessionReference, {
        ...validSessionDocument(OWNER_UID),
        selfCriticismMinutes: 30,
      }),
    );

    const beforeNoteUpdate = (await getDoc(sessionReference)).data() ?? {};
    const noteBatch = writeBatch(firestore);
    noteBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument("session-1", 1, beforeNoteUpdate),
    );
    noteBatch.update(sessionReference, {
      note: "互換フィールドを保持して更新",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(noteBatch.commit());

    const beforeActualWorkChange =
      (await getDoc(sessionReference)).data() ?? {};
    const actualWorkBatch = writeBatch(firestore);
    actualWorkBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/2`,
      ),
      validRevisionDocument(
        "session-1",
        2,
        beforeActualWorkChange,
        ["actualWorkMinutes"],
      ),
    );
    actualWorkBatch.update(sessionReference, {
      actualWorkMinutes: 70,
      version: 3,
      updatedAt: serverTimestamp(),
    });
    await assertFails(actualWorkBatch.commit());

    const selfCriticismBatch = writeBatch(firestore);
    selfCriticismBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/2`,
      ),
      validRevisionDocument(
        "session-1",
        2,
        beforeActualWorkChange,
        ["selfCriticismMinutes"],
      ),
    );
    selfCriticismBatch.update(sessionReference, {
      selfCriticismMinutes: 20,
      version: 3,
      updatedAt: serverTimestamp(),
    });
    await assertFails(selfCriticismBatch.commit());
  });

  it("セッション作成とactiveSession削除を同じatomic writeで許可する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const activeReference = doc(
      firestore,
      `users/${OWNER_UID}/activeSession/current`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/from-active`,
    );
    const session: Record<string, unknown> = {
      ...validSessionDocument(OWNER_UID),
      selfCriticismMinutes: 30,
    };
    delete session.actualWorkMinutes;

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(activeReference, validActiveSessionDocument(OWNER_UID)),
    );

    const batch = writeBatch(firestore);
    batch.set(sessionReference, session);
    batch.delete(activeReference);
    await assertSucceeds(batch.commit());

    const activeAfter = await getDoc(activeReference);
    const sessionAfter = await getDoc(sessionReference);
    if (activeAfter.exists() || !sessionAfter.exists()) {
      throw new Error("atomic write後の文書状態が不正です");
    }
  });

  it("atomic writeのセッションが不正ならactiveSession削除も拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const activeReference = doc(
      firestore,
      `users/${OWNER_UID}/activeSession/current`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/invalid-from-active`,
    );

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(activeReference, validActiveSessionDocument(OWNER_UID)),
    );

    const batch = writeBatch(firestore);
    batch.set(sessionReference, {
      ...validSessionDocument(OWNER_UID),
      unexpected: true,
    });
    batch.delete(activeReference);
    await assertFails(batch.commit());

    const activeAfter = await getDoc(activeReference);
    const sessionAfter = await getDoc(sessionReference);
    if (!activeAfter.exists() || sessionAfter.exists()) {
      throw new Error("失敗したatomic writeが一部だけ反映されています");
    }
  });

  it("deletingにはboolean以外を保存できない", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(reference, validSessionDocument(OWNER_UID)),
    );
    await assertFails(
      setDoc(reference, { deleting: "broken" }, { merge: true }),
    );
  });

  it("新規セッションの自由記述は平文を許可し旧暗号文を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    await assertSucceeds(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/libraries/library-1`),
        validLibraryDocument(OWNER_UID),
      ),
    );
    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/legacy-ciphertext`),
        {
          ...validSessionDocument(OWNER_UID),
          plannedTaskText: "hibi:e1:MTIzNDU2Nzg5MDEy:ciphertext",
        },
      ),
    );
  });

  it("既存の旧暗号化形式は編集を拒否し削除だけを許可する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );
    const legacy = {
      ...validSessionDocument(OWNER_UID),
      plannedTaskText: "hibi:e1:MTIzNDU2Nzg5MDEy:planned",
      actualTaskText: "hibi:e1:MTIzNDU2Nzg5MDEy:actual",
      nextDayNote: "hibi:e1:MTIzNDU2Nzg5MDEy:nextday",
      note: "hibi:e1:MTIzNDU2Nzg5MDEy:note",
      encryptionVersion: 1,
    };
    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(
          context.firestore(),
          `users/${OWNER_UID}/libraries/library-1`,
        ),
        validLibraryDocument(OWNER_UID),
      );
      await setDoc(
        doc(
          context.firestore(),
          `users/${OWNER_UID}/sessions/session-1`,
        ),
        legacy,
      );
    });

    const before = (await getDoc(sessionReference)).data() ?? {};
    const editBatch = writeBatch(firestore);
    editBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument("session-1", 1, before),
    );
    editBatch.update(sessionReference, {
      note: "旧暗号文を上書き",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertFails(editBatch.commit());

    await assertSucceeds(
      setDoc(
        sessionReference,
        { deleting: true, updatedAt: serverTimestamp() },
        { merge: true },
      ),
    );
    await assertSucceeds(deleteDoc(sessionReference));
  });

  it("親セッションがない更新履歴の作成を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/missing/revisions/revision-1`,
    );

    await assertFails(setDoc(reference, TEST_DOCUMENT));
  });

  it("親versionを同時更新しない単独の更新履歴作成を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );
    const revisionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1/revisions/1`,
    );
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(sessionReference, validSessionDocument(OWNER_UID)),
    );
    const sessionSnapshot = await getDoc(sessionReference);

    await assertFails(
      setDoc(
        revisionReference,
        validRevisionDocument(
          "session-1",
          1,
          sessionSnapshot.data() ?? {},
        ),
      ),
    );
  });

  it("対応する更新履歴を同じcommitで作らないセッション更新を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(sessionReference, validSessionDocument(OWNER_UID)),
    );
    await assertFails(
      setDoc(
        sessionReference,
        {
          note: "履歴なしの変更",
          version: 2,
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
  });

  it("更新前version由来でないIDや改ざんsnapshotの更新履歴を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );

    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(sessionReference, validSessionDocument(OWNER_UID)),
    );
    const before = (await getDoc(sessionReference)).data() ?? {};

    const wrongIdBatch = writeBatch(firestore);
    wrongIdBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/random`,
      ),
      validRevisionDocument("session-1", 1, before),
    );
    wrongIdBatch.update(sessionReference, {
      note: "更新1",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertFails(wrongIdBatch.commit());

    const tamperedSnapshotBatch = writeBatch(firestore);
    tamperedSnapshotBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument("session-1", 1, {
        ...before,
        note: "snapshotを改ざん",
      }),
    );
    tamperedSnapshotBatch.update(sessionReference, {
      note: "更新2",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertFails(tamperedSnapshotBatch.commit());

    const wrongFieldsBatch = writeBatch(firestore);
    wrongFieldsBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument(
        "session-1",
        1,
        before,
        ["anxietyScore"],
      ),
    );
    wrongFieldsBatch.update(sessionReference, {
      note: "更新3",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertFails(wrongFieldsBatch.commit());
  });

  it("アーカイブ済み図書館への新規参照を拒否し既存参照の編集は許可する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const firstLibraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const secondLibraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-2`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );

    await assertSucceeds(
      setDoc(firstLibraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(secondLibraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(sessionReference, validSessionDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(
        firstLibraryReference,
        {
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );

    await assertFails(
      setDoc(
        doc(
          firestore,
          `users/${OWNER_UID}/sessions/session-new`,
        ),
        validSessionDocument(OWNER_UID),
      ),
    );

    const beforeExistingEdit =
      (await getDoc(sessionReference)).data() ?? {};
    const existingEditBatch = writeBatch(firestore);
    existingEditBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument("session-1", 1, beforeExistingEdit),
    );
    existingEditBatch.update(sessionReference, {
      note: "過去の記録は編集できる",
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(existingEditBatch.commit());

    await assertSucceeds(
      setDoc(
        secondLibraryReference,
        {
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    const beforeLibraryChange =
      (await getDoc(sessionReference)).data() ?? {};
    const libraryChangeBatch = writeBatch(firestore);
    libraryChangeBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/2`,
      ),
      validRevisionDocument(
        "session-1",
        2,
        beforeLibraryChange,
        ["libraryId"],
      ),
    );
    libraryChangeBatch.update(sessionReference, {
      libraryId: "library-2",
      version: 3,
      updatedAt: serverTimestamp(),
    });
    await assertFails(libraryChangeBatch.commit());
  });

  it("同じlibraryIdを維持する編集でも図書館文書がなければ拒否する", async () => {
    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(
          context.firestore(),
          `users/${OWNER_UID}/sessions/session-1`,
        ),
        validSessionDocument(OWNER_UID),
      );
    });
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );
    const before = (await getDoc(sessionReference)).data() ?? {};
    const batch = writeBatch(firestore);
    batch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument("session-1", 1, before),
    );
    batch.update(sessionReference, {
      note: "参照切れのまま編集",
      version: 2,
      updatedAt: serverTimestamp(),
    });

    await assertFails(batch.commit());
  });

  it("図書館のアーカイブは一方向かつ専用更新に限定し物理削除を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );

    await assertFails(
      setDoc(libraryReference, {
        ...validLibraryDocument(OWNER_UID),
        archivedAt: serverTimestamp(),
      }),
    );
    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertSucceeds(
      setDoc(
        libraryReference,
        {
          name: "中央図書館（更新）",
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertFails(
      setDoc(
        libraryReference,
        {
          name: "同時に改名",
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertSucceeds(
      setDoc(
        libraryReference,
        {
          archivedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertFails(
      setDoc(
        libraryReference,
        {
          archivedAt: deleteField(),
          updatedAt: serverTimestamp(),
        },
        { merge: true },
      ),
    );
    await assertFails(deleteDoc(libraryReference));
  });

  it("所有者フィールドやスコアが不正な文書を拒否する", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const libraryReference = doc(
      firestore,
      `users/${OWNER_UID}/libraries/library-1`,
    );
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );

    await assertFails(
      setDoc(libraryReference, validLibraryDocument(OTHER_UID)),
    );
    await assertSucceeds(
      setDoc(libraryReference, validLibraryDocument(OWNER_UID)),
    );
    await assertFails(
      setDoc(sessionReference, {
        ...validSessionDocument(OWNER_UID),
        concentrationScore: 11,
      }),
    );
    await assertFails(
      setDoc(sessionReference, {
        ...validSessionDocument(OWNER_UID),
        selfCriticismScore: 11,
      }),
    );
  });

  it("自己否定時間を保持した旧記録を移行でき、新規記録にも保存できる", async () => {
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const sessionReference = doc(
      firestore,
      `users/${OWNER_UID}/sessions/session-1`,
    );
    const oldSession: Record<string, unknown> = {
      ...validSessionDocument(OWNER_UID),
      selfCriticismMinutes: 30,
    };
    delete oldSession.selfCriticismScore;

    await testEnvironment.withSecurityRulesDisabled(async (context) => {
      await setDoc(
        doc(
          context.firestore(),
          `users/${OWNER_UID}/libraries/library-1`,
        ),
        validLibraryDocument(OWNER_UID),
      );
      await setDoc(
        doc(
          context.firestore(),
          `users/${OWNER_UID}/sessions/session-1`,
        ),
        oldSession,
      );
    });

    const before = (await getDoc(sessionReference)).data() ?? {};
    const migrationBatch = writeBatch(firestore);
    migrationBatch.set(
      doc(
        firestore,
        `users/${OWNER_UID}/sessions/session-1/revisions/1`,
      ),
      validRevisionDocument(
        "session-1",
        1,
        before,
        ["selfCriticismScore"],
      ),
    );
    migrationBatch.update(sessionReference, {
      selfCriticismScore: 3,
      version: 2,
      updatedAt: serverTimestamp(),
    });
    await assertSucceeds(migrationBatch.commit());

    await assertFails(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/old-format-new`),
        oldSession,
      ),
    );
    await assertSucceeds(
      setDoc(
        doc(firestore, `users/${OWNER_UID}/sessions/mixed-format-new`),
        {
          ...validSessionDocument(OWNER_UID),
          selfCriticismMinutes: 30,
        },
      ),
    );
  });

  it("想定外のトップレベルコレクションへの読み書きを拒否する", async () => {
    const path = "admin/settings";
    await seedDocument(path);
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(firestore, path);

    await assertFails(getDoc(reference));
    await assertFails(setDoc(reference, TEST_DOCUMENT));
  });

  it("users 配下でも想定外のサブコレクションへの読み書きを拒否する", async () => {
    const path = `users/${OWNER_UID}/private/settings`;
    await seedDocument(path);
    const firestore = testEnvironment
      .authenticatedContext(OWNER_UID)
      .firestore();
    const reference = doc(firestore, path);

    await assertFails(getDoc(reference));
    await assertFails(setDoc(reference, TEST_DOCUMENT));
  });
});
