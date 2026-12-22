const {
  initializeTestEnvironment,
  assertFails,
  assertSucceeds,
} = require("@firebase/rules-unit-testing");
const { test, before, after, beforeEach } = require("node:test");
const fs = require("node:fs");

let testEnv;
const PROJECT_ID = process.env.GCP_PROJECT || "demo-no-project";
const ALICE_UID = "alice_owner_1";
const BOB_UID = "bob_other_2";

const [emulatorHost, emulatorPortStr] = (
  process.env.FIRESTORE_EMULATOR_HOST || "127.0.0.1:8085"
).split(":");
const emulatorPort = parseInt(emulatorPortStr, 10);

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

const past = (ms = 5000) => new Date(Date.now() - ms);

test("Unauthenticated users are denied all collections", async () => {
  const unauth = testEnv.unauthenticatedContext().firestore();
  await assertFails(unauth.collection(`users/${ALICE_UID}/products`).get());
  await assertFails(unauth.collection(`users/${ALICE_UID}/contacts`).get());
  await assertFails(unauth.collection(`users/${ALICE_UID}/invoices`).get());
  await assertFails(unauth.collection(`users/${ALICE_UID}/cash_movements`).get());
  await assertFails(unauth.collection(`users/${ALICE_UID}/settings`).get());
});

test("Cross-user isolation blocks Bob from reading or writing Alice's shop", async () => {
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  await testEnv.withSecurityRulesDisabled(async (ctx) => {
    await ctx.firestore().doc(`users/${ALICE_UID}/products/prod_1`).set({
      userId: ALICE_UID,
      name: "Mobil 1 5W-30",
      category: "ENGINE_OIL",
      unit: "BOTTLE",
      quantity: 12,
      purchasePrice: 40,
      salePrice: 55,
      createdAt: past(10000),
      updatedAt: past(10000),
    });
  });

  await assertFails(bob.collection(`users/${ALICE_UID}/products`).get());
  await assertFails(bob.doc(`users/${ALICE_UID}/products/prod_1`).get());
  await assertFails(
    bob.doc(`users/${ALICE_UID}/products/prod_1`).update({
      quantity: 0,
      updatedAt: past(),
    })
  );
  await assertFails(bob.doc(`users/${ALICE_UID}/products/prod_1`).delete());
});

test("Products: valid create, full edit, stock decrement, and invalid rejects", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = past(10000);
  const ref = alice.doc(`users/${ALICE_UID}/products/prod_oil_1`);

  await assertSucceeds(
    ref.set({
      userId: ALICE_UID,
      name: "موبيل 1 - 5W-30",
      brand: "Mobil 1",
      category: "ENGINE_OIL",
      viscosity: "5W-30",
      unit: "BOTTLE",
      volumeLiters: 4,
      quantity: 20,
      minStockAlert: 5,
      purchasePrice: 120,
      salePrice: 165,
      sku: "MOB-5W30-4L",
      notes: "زيت تخليقي بالكامل",
      createdAt: created,
      updatedAt: created,
    })
  );

  // List empty or populated subcollection succeeds for owner
  await assertSucceeds(alice.collection(`users/${ALICE_UID}/products`).get());

  // Partial stock update (sale decrement)
  await assertSucceeds(
    ref.update({
      quantity: 18,
      updatedAt: past(1000),
    })
  );

  // Partial stock + purchase price update (purchase)
  await assertSucceeds(
    ref.update({
      quantity: 30,
      purchasePrice: 118.5,
      updatedAt: past(500),
    })
  );

  // Reject negative quantity
  await assertFails(
    ref.update({
      quantity: -1,
      updatedAt: past(200),
    })
  );

  // Reject ghost `id` field on create
  await assertFails(
    alice.doc(`users/${ALICE_UID}/products/prod_bad`).set({
      id: "prod_bad",
      userId: ALICE_UID,
      name: "Bad",
      category: "ENGINE_OIL",
      unit: "BOTTLE",
      quantity: 5,
      purchasePrice: 10,
      salePrice: 20,
      createdAt: created,
      updatedAt: created,
    })
  );

  // Reject future timestamp
  await assertFails(
    alice.doc(`users/${ALICE_UID}/products/prod_future`).set({
      userId: ALICE_UID,
      name: "Future Oil",
      category: "ENGINE_OIL",
      unit: "BOTTLE",
      quantity: 5,
      purchasePrice: 10,
      salePrice: 20,
      createdAt: new Date(Date.now() + 60000),
      updatedAt: new Date(Date.now() + 60000),
    })
  );
});

test("Contacts: valid create, balance update, and immutable guard", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = past(10000);
  const ref = alice.doc(`users/${ALICE_UID}/contacts/cust_1`);

  await assertSucceeds(
    ref.set({
      userId: ALICE_UID,
      name: "أحمد محمد",
      type: "CUSTOMER",
      phone: "0551234567",
      address: "الرياض",
      vehicleInfo: "تويوتا كامري 2022",
      companyName: "",
      balance: 0,
      notes: "عميل دائم",
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    ref.update({
      balance: 250.5,
      updatedAt: past(1000),
    })
  );

  await assertFails(
    ref.update({
      createdAt: past(500),
      updatedAt: past(500),
    })
  );
});

test("Invoices: valid create, payment settlement update, and reject tampering", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = past(10000);
  const ref = alice.doc(`users/${ALICE_UID}/invoices/inv_1`);

  await assertSucceeds(
    ref.set({
      userId: ALICE_UID,
      invoiceNumber: "INV-0001",
      type: "SALE",
      contactId: "cust_1",
      contactName: "أحمد محمد",
      vehiclePlate: "أ ب ج 1234",
      mileageKm: 85000,
      items: [
        {
          productId: "prod_oil_1",
          productName: "موبيل 1 - 5W-30",
          unit: "BOTTLE",
          quantity: 1,
          unitPrice: 165,
          lineTotal: 165,
        },
      ],
      subtotal: 165,
      discount: 15,
      totalAmount: 150,
      paidAmount: 100,
      remainingAmount: 50,
      paymentMethod: "CASH",
      status: "PARTIAL",
      notes: "تغيير زيت مع فلتر",
      createdAt: created,
      updatedAt: created,
    })
  );

  // Settle remaining debt
  await assertSucceeds(
    ref.update({
      paidAmount: 150,
      remainingAmount: 0,
      status: "PAID",
      updatedAt: past(500),
    })
  );

  // Reject mutating invoiceNumber or totalAmount
  await assertFails(
    ref.update({
      totalAmount: 1,
      updatedAt: past(200),
    })
  );
  await assertFails(
    ref.update({
      invoiceNumber: "HACKED",
      updatedAt: past(200),
    })
  );
});

test("Cash movements: valid create/update and reject zero amount", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = past(10000);
  const ref = alice.doc(`users/${ALICE_UID}/cash_movements/mov_1`);

  await assertSucceeds(
    ref.set({
      userId: ALICE_UID,
      type: "IN",
      category: "SALE",
      amount: 150,
      paymentMethod: "CASH",
      description: "تحصيل فاتورة مبيعات INV-0001",
      referenceId: "inv_1",
      referenceLabel: "INV-0001",
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    ref.update({
      amount: 160,
      description: "تعديل مبلغ فاتورة",
      updatedAt: past(1000),
    })
  );

  await assertFails(
    alice.doc(`users/${ALICE_UID}/cash_movements/mov_zero`).set({
      userId: ALICE_UID,
      type: "OUT",
      category: "EXPENSE",
      amount: 0,
      paymentMethod: "CASH",
      description: "صفر غير مسموح",
      createdAt: created,
      updatedAt: created,
    })
  );
});

test("Shop settings: create, update profile, increment sequence, deny delete", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const created = past(10000);
  const ref = alice.doc(`users/${ALICE_UID}/settings/shop_profile`);

  await assertSucceeds(
    ref.set({
      userId: ALICE_UID,
      shopName: "زيوت بلس",
      ownerName: "أحمد",
      phone: "0500000000",
      address: "الرياض",
      currency: "ر.س",
      invoiceFooter: "شكراً لتعاملكم معنا",
      taxNumber: "",
      nextSaleSeq: 1,
      nextPurchaseSeq: 1,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    ref.update({
      nextSaleSeq: 2,
      updatedAt: past(1000),
    })
  );

  await assertSucceeds(
    ref.update({
      shopName: "زيوت بلس لخدمة السيارات",
      currency: "ج.م",
      updatedAt: past(500),
    })
  );

  await assertFails(ref.delete());
});

test("Staff users: valid create, update permissions, cross-user deny, invalid role reject", async () => {
  const alice = testEnv.authenticatedContext(ALICE_UID).firestore();
  const bob = testEnv.authenticatedContext(BOB_UID).firestore();
  const unauth = testEnv.unauthenticatedContext().firestore();
  const created = past(10000);
  const ref = alice.doc(`users/${ALICE_UID}/staff_users/staff_cashier_1`);

  await assertSucceeds(
    ref.set({
      userId: ALICE_UID,
      username: "ahmed",
      displayName: "أحمد علي",
      role: "CASHIER",
      active: true,
      pinHash: "a".repeat(64),
      canViewDashboard: false,
      canManageInventory: false,
      canAdjustStock: false,
      canCreateSales: true,
      canCreatePurchases: false,
      canDeleteInvoices: false,
      canViewCash: true,
      canManageCash: false,
      canManageContacts: true,
      canManageSettings: false,
      canManageUsers: false,
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(alice.collection(`users/${ALICE_UID}/staff_users`).get());

  await assertSucceeds(
    ref.update({
      role: "MANAGER",
      canManageInventory: true,
      canCreatePurchases: true,
      updatedAt: past(500),
    })
  );

  // Reject unauthenticated & cross-user access
  await assertFails(unauth.collection(`users/${ALICE_UID}/staff_users`).get());
  await assertFails(bob.doc(`users/${ALICE_UID}/staff_users/staff_cashier_1`).get());
  await assertFails(bob.doc(`users/${ALICE_UID}/staff_users/staff_cashier_1`).delete());

  // Reject invalid role
  await assertFails(
    ref.update({
      role: "SUPER_ADMIN",
      updatedAt: past(200),
    })
  );

  // Reject short username
  await assertFails(
    ref.update({
      username: "a",
      updatedAt: past(200),
    })
  );

  // Verify createdByUsername allowed on invoices and cash movements
  await assertSucceeds(
    alice.doc(`users/${ALICE_UID}/invoices/inv_staff_1`).set({
      userId: ALICE_UID,
      invoiceNumber: "INV-0099",
      type: "SALE",
      contactName: "عميل نقدي",
      items: [{ productId: "p1", productName: "زيت 5W-30", unit: "BOTTLE", quantity: 1, unitPrice: 50, lineTotal: 50 }],
      subtotal: 50,
      discount: 0,
      totalAmount: 50,
      paidAmount: 50,
      remainingAmount: 0,
      paymentMethod: "CASH",
      status: "PAID",
      createdByUsername: "ahmed",
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(
    alice.doc(`users/${ALICE_UID}/cash_movements/mov_staff_1`).set({
      userId: ALICE_UID,
      type: "IN",
      category: "SALE",
      amount: 50,
      paymentMethod: "CASH",
      description: "بيع بواسطة أحمد",
      createdByUsername: "ahmed",
      createdAt: created,
      updatedAt: created,
    })
  );

  await assertSucceeds(ref.delete());
});

