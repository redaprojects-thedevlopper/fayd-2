const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_123";
const BOB_UID = "bob_456";
const ADMIN_UID = "admin_999";

const [emulatorHost, emulatorPortStr] = (process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085").split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

function tsNow() {
  return new Date();
}

before(async () => {
  const rules = fs.readFileSync("./firestore.rules", "utf8");
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: {
      rules,
      host: emulatorHost,
      port: emulatorPort,
    },
  });
});

after(async () => {
  if (testEnv) {
    await testEnv.cleanup();
  }
});

beforeEach(async () => {
  if (testEnv) {
    await testEnv.clearFirestore();
  }
});

async function seedUsersAndPost() {
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    const db = ctx.firestore();
    const now = tsNow();
    await db.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      name: "Alice",
      username: "alice",
      bio: "Hello RedSocial",
      location: "Paris",
      postsCount: 1,
      followersCount: 0,
      followingCount: 0,
      isPublic: true,
      isSuspended: false,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("users").doc(BOB_UID).set({
      userId: BOB_UID,
      name: "Bob",
      username: "bob",
      bio: "Builder",
      location: "Cairo",
      postsCount: 0,
      followersCount: 0,
      followingCount: 0,
      isPublic: true,
      isSuspended: false,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("posts").doc("pub_post_1").set({
      authorId: ALICE_UID,
      authorName: "Alice",
      authorUsername: "alice",
      title: "Launch Day",
      content: "Welcome to RedSocial!",
      mediaImages: [],
      videoUrl: "",
      linkUrl: "",
      hashtags: ["redsocial"],
      location: "Paris",
      visibility: "public",
      likesCount: 0,
      commentsCount: 0,
      sharesCount: 0,
      createdAt: now,
      updatedAt: now,
    });
    await db.collection("posts").doc("priv_post_1").set({
      authorId: ALICE_UID,
      authorName: "Alice",
      authorUsername: "alice",
      title: "Private Draft",
      content: "Only Alice sees this",
      mediaImages: [],
      videoUrl: "",
      linkUrl: "",
      hashtags: [],
      location: "",
      visibility: "private",
      likesCount: 0,
      commentsCount: 0,
      sharesCount: 0,
      createdAt: now,
      updatedAt: now,
    });
  });
}

test("Unauthenticated user: cannot read posts or users", async () => {
  await seedUsersAndPost();
  const unauthDb = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauthDb.collection("posts").where("visibility", "==", "public").get());
  await assertFails(unauthDb.collection("users").where("isPublic", "==", true).get());
});

test("User profile creation: rejects self-suspension or ghost field (Shadow Update)", async () => {
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const now = tsNow();
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      name: "Alice",
      username: "alice",
      bio: "",
      location: "",
      postsCount: 0,
      followersCount: 0,
      followingCount: 0,
      isPublic: true,
      isSuspended: true, // forbidden on self-create
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      name: "Alice",
      username: "alice",
      bio: "",
      location: "",
      postsCount: 0,
      followersCount: 0,
      followingCount: 0,
      isPublic: true,
      isSuspended: false,
      isVerified: true, // ghost field
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).set({
      userId: ALICE_UID,
      name: "Alice",
      username: "alice",
      bio: "",
      location: "",
      postsCount: 0,
      followersCount: 0,
      followingCount: 0,
      isPublic: true,
      isSuspended: false,
      createdAt: now,
      updatedAt: now,
    })
  );
});

test("PII Isolation: Bob cannot read Alice's private settings subcollection", async () => {
  await seedUsersAndPost();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await assertSucceeds(
    aliceDb.collection("users").doc(ALICE_UID).collection("private").doc("settings").set({
      userId: ALICE_UID,
      email: "alice@example.com",
      languageCode: "en",
      notifyLikes: true,
      notifyComments: true,
      notifyFollows: true,
      notifyReplies: true,
      notifyMessages: true,
      updatedAt: tsNow(),
    })
  );
  await assertFails(
    bobDb.collection("users").doc(ALICE_UID).collection("private").doc("settings").get()
  );
});

test("Global Feed Query Alignment: Bob can query public posts, cannot read Alice's private post or unfiltered list", async () => {
  await seedUsersAndPost();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  await assertSucceeds(bobDb.collection("posts").where("visibility", "==", "public").get());
  await assertFails(bobDb.collection("posts").get());
  await assertFails(bobDb.collection("posts").doc("priv_post_1").get());
});

test("Post Interaction & Ownership: Bob can increment likesCount by +1, cannot edit Alice's post content or delete it", async () => {
  await seedUsersAndPost();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const now = tsNow();
  await assertSucceeds(
    bobDb.collection("posts").doc("pub_post_1").collection("likes").doc(BOB_UID).set({
      userId: BOB_UID,
      postId: "pub_post_1",
      postAuthorId: ALICE_UID,
      postVisibility: "public",
      createdAt: now,
    })
  );
  await assertSucceeds(
    bobDb.collection("posts").doc("pub_post_1").update({
      likesCount: 1,
      updatedAt: now,
    })
  );
  await assertFails(
    bobDb.collection("posts").doc("pub_post_1").update({
      content: "Hacked!",
      updatedAt: now,
    })
  );
  await assertFails(bobDb.collection("posts").doc("pub_post_1").delete());
});

test("Email Spoofing Test: Unverified admin email cannot act as admin", async () => {
  await seedUsersAndPost();
  const spoofDb = testEnv.authenticatedContext("spoof_user", {
    email: "redahajarlabubu@gmail.com",
    email_verified: false,
  }).firestore();
  await assertFails(spoofDb.collection("posts").doc("pub_post_1").delete());

  const realAdminDb = testEnv.authenticatedContext(ADMIN_UID, {
    email: "redahajarlabubu@gmail.com",
    email_verified: true,
  }).firestore();
  await assertSucceeds(realAdminDb.collection("posts").doc("pub_post_1").delete());
});

test("Conversations & Messages: Only participants can read/send messages", async () => {
  await seedUsersAndPost();
  const aliceDb = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const charlieDb = testEnv.authenticatedContext("charlie_789").firestore();
  const now = tsNow();
  const convId = `${ALICE_UID}_${BOB_UID}`;

  await assertSucceeds(
    aliceDb.collection("conversations").doc(convId).set({
      participantIds: [ALICE_UID, BOB_UID],
      participantNames: { [ALICE_UID]: "Alice", [BOB_UID]: "Bob" },
      lastMessageText: "Hi Bob!",
      lastSenderId: ALICE_UID,
      unreadForUserIds: [BOB_UID],
      lastMessageAt: now,
      createdAt: now,
    })
  );
  await assertSucceeds(
    bobDb.collection("conversations").doc(convId).collection("messages").doc("msg_1").set({
      conversationId: convId,
      senderId: BOB_UID,
      participantIds: [ALICE_UID, BOB_UID],
      text: "Hey Alice!",
      readByUserIds: [BOB_UID],
      createdAt: now,
    })
  );
  await assertFails(charlieDb.collection("conversations").doc(convId).get());
  await assertFails(
    charlieDb.collection("conversations").doc(convId).collection("messages").doc("msg_2").set({
      conversationId: convId,
      senderId: "charlie_789",
      participantIds: [ALICE_UID, BOB_UID],
      text: "Intruder",
      readByUserIds: ["charlie_789"],
      createdAt: now,
    })
  );
});

test("Reports & Terminal State Locking: Admin can resolve pending report, cannot reopen resolved report", async () => {
  await seedUsersAndPost();
  const bobDb = testEnv.authenticatedContext(BOB_UID).firestore();
  const adminDb = testEnv.authenticatedContext(ADMIN_UID, {
    email: "redahajarlabubu@gmail.com",
    email_verified: true,
  }).firestore();
  const now = tsNow();

  await assertSucceeds(
    bobDb.collection("reports").doc("rep_1").set({
      reporterId: BOB_UID,
      targetType: "post",
      targetId: "pub_post_1",
      targetAuthorId: ALICE_UID,
      reason: "Spam content",
      status: "pending",
      createdAt: now,
      updatedAt: now,
    })
  );
  await assertFails(bobDb.collection("reports").doc("rep_1").update({ status: "resolved", updatedAt: now }));
  await assertSucceeds(adminDb.collection("reports").doc("rep_1").update({ status: "resolved", updatedAt: now }));
  await assertFails(adminDb.collection("reports").doc("rep_1").update({ status: "pending", updatedAt: now }));
});
