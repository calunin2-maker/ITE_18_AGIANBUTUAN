const assert = require('node:assert/strict');
const { randomUUID } = require('node:crypto');

const base = 'http://127.0.0.1:3000';
const adminEmail = process.argv[2];
const adminPassword = process.env.ADMIN_PASSWORD;
const samplePassword = 'AgianButuan local smoke test only 42!';
const run = randomUUID();

async function call(path, expected, { method = 'GET', token, body } = {}) {
  const form = body instanceof FormData;
  const response = await fetch(base + path, {
    method,
    headers: {
      ...(token && { authorization: 'Bearer ' + token }),
      ...(body && !form && { 'content-type': 'application/json' }),
    },
    body: form ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const payload = response.headers.get('content-type')?.includes('json')
    ? await response.json()
    : await response.text();
  assert.equal(
    response.status,
    expected,
    `${method} ${path}: ${JSON.stringify(payload)}`,
  );
  return payload;
}

function post(path, token, body, expected = 201) {
  return call(path, expected, { method: 'POST', token, body });
}

async function login(email, password) {
  return (await post('/auth/login', undefined, { email, password }, 200))
    .accessToken;
}

async function account(role, name) {
  const email = `${name}-${run}@example.com`;
  await post('/auth/register', undefined, {
    role,
    email,
    password: samplePassword,
    firstName: name,
    lastName: 'Smoke Test',
    businessName: `${name} ${run}`,
  });
  return login(email, samplePassword);
}

function daysFromNow(days) {
  const date = new Date(Date.now() + days * 86400000);
  return date.toISOString().slice(0, 10);
}

async function main() {
  if (!adminEmail || !adminPassword)
    throw new Error('Supply the local admin email and set ADMIN_PASSWORD.');
  await call('/health/ready', 200);
  const admin = await login(adminEmail, adminPassword);
  const provider = await account('Provider', 'owner');
  const outsider = await account('Provider', 'outsider');
  const tourist = await account('Tourist', 'traveler');
  const [type] = await call('/services/types', 200);
  const listing = await post('/services', provider, {
    serviceTypeId: type.id,
    name: 'Smoke Test Tour',
    location: 'Butuan City',
    description: 'Local integration test listing',
    price: '500.00',
  });

  const requestBody = {
    serviceId: listing.id,
    externalReference: 'SMOKE-' + run,
    scheduledDate: daysFromNow(7),
    scheduledTime: '09:30',
  };
  const link = await post('/external-booking-requests', tourist, requestBody);
  await post('/external-booking-requests', tourist, requestBody, 409);
  await post(
    `/external-booking-requests/${link.id}/review`,
    outsider,
    { status: 'Approved' },
    404,
  );
  const approved = await post(
    `/external-booking-requests/${link.id}/review`,
    provider,
    { status: 'Approved' },
  );
  await post(
    `/external-booking-requests/${link.id}/review`,
    provider,
    { status: 'Approved' },
    409,
  );
  const bookingPath = '/bookings/' + approved.booking_id;
  assert.equal(
    (await call(bookingPath, 200, { token: tourist })).bookingSource,
    'EXTERNAL',
  );
  console.log('External booking and ownership passed.');

  const [disruptionType] = await call('/disruption-types', 200, {
    token: tourist,
  });
  const report = await post('/disruptions', tourist, {
    disruptionTypeId: disruptionType.id,
    title: 'Smoke Test Road Closure',
    roadName: 'Test road',
    locationDescription: 'Near the tour meeting point',
    description: 'Test description',
    latitude: 8.95,
    longitude: 125.54,
  });
  const disruptionPath = '/disruptions/' + report.id;
  await post(disruptionPath + '/review', provider, { status: 'Verified' }, 403);
  await post(
    disruptionPath + '/affected-bookings',
    provider,
    { bookingId: approved.booking_id, remarks: 'Uses the closed road' },
    409,
  );
  await post(disruptionPath + '/review', admin, { status: 'Verified' });
  const attachment = new FormData();
  const contents = '%PDF-1.4\nAgianButuan local smoke-test evidence\n%%EOF';
  attachment.append(
    'file',
    new Blob([contents], { type: 'application/pdf' }),
    'smoke.pdf',
  );
  const media = await post(disruptionPath + '/media', tourist, attachment);
  assert.equal(
    await call(disruptionPath + '/media/' + media.id, 200, { token: admin }),
    contents,
  );
  const detail = await call(disruptionPath, 200, { token: tourist });
  assert.equal(detail.updates.length, 2);
  assert.equal(detail.media[0].id, media.id);

  const block = await post(
    `/services/${listing.id}/availability-blocks`,
    provider,
    {
      startsOn: requestBody.scheduledDate,
      endsOn: requestBody.scheduledDate,
      reason: 'Road closed',
      disruptionId: report.id,
    },
  );
  await post(
    '/bookings',
    tourist,
    { serviceId: listing.id, scheduledDate: requestBody.scheduledDate },
    409,
  );
  await post(`/availability-blocks/${block.id}/end`, outsider, undefined, 404);
  const affected = await post(disruptionPath + '/affected-bookings', provider, {
    bookingId: approved.booking_id,
    remarks: 'The original route uses the closed road',
  });
  console.log(
    'Disruption verification, evidence, availability and affected booking passed.',
  );

  const reschedule = await post('/rescheduling-requests', tourist, {
    affectedBookingId: affected.id,
    reason: 'Road is closed',
  });
  await post(
    '/rescheduling-requests',
    tourist,
    { affectedBookingId: affected.id, reason: 'Duplicate' },
    409,
  );
  const reschedulePath = '/rescheduling-requests/' + reschedule.id;
  const newDate = daysFromNow(9);
  const offer = await post(reschedulePath + '/offers', provider, {
    alternativeDate: newDate,
    alternativeTime: '13:00',
    alternativeLocation: 'New meeting point',
    additionalCost: '25.00',
  });
  await post(reschedulePath + '/offers/' + offer.id + '/decision', tourist, {
    status: 'Accepted',
  });
  const history = await post(reschedulePath + '/confirm', provider);
  assert.equal(history.booking_id, approved.booking_id);
  const booking = await call(bookingPath, 200, { token: tourist });
  assert.equal(booking.scheduledDate, newDate);
  assert.equal(booking.scheduledLocation, 'New meeting point');
  assert.equal(booking.totalAmount, '525.00');
  console.log('Rescheduling and booking history passed.');

  const options = await call('/payment-options', 200, { token: tourist });
  const method = options.methods.find((item) => item.name === 'Cash');
  const mode = options.modes.find((item) => item.name === 'Direct to Provider');
  const amount = '100.00';
  const paymentsPath = bookingPath + '/payments';
  const payment = await post(paymentsPath, tourist, {
    paymentMethodId: method.id,
    paymentModeId: mode.id,
    amount,
  });
  const paymentPath = paymentsPath + '/' + payment.id;
  const currentRate = (
    await call('/commission-rates', 200, { token: admin })
  )[0].rate_percentage;
  try {
    await post('/commission-rates', admin, { ratePercentage: '10' });
    await post(paymentPath + '/status', tourist, { status: 'Paid' }, 403);
    await post(paymentPath + '/status', provider, { status: 'Paid' });
    await post(paymentPath + '/status', provider, { status: 'Paid' });
    const paid = await call(paymentPath, 200, { token: tourist });
    assert.equal(paid.logs.length, 2);
    assert.deepEqual(
      Object.fromEntries(
        paid.allocations.map((item) => [
          item.allocation_type,
          Number(item.amount),
        ]),
      ),
      { 'Platform Commission': 10, 'Provider Share': 90 },
    );
    assert.equal(
      (await call(paymentsPath, 200, { token: tourist })).balance,
      '425.00',
    );
    await post(
      paymentsPath,
      tourist,
      { paymentMethodId: method.id, paymentModeId: mode.id, amount: '426.00' },
      409,
    );
    const systemMode = options.modes.find(
      (item) => item.name === 'Through System',
    );
    const systemMethod = options.methods.find(
      (item) => item.name === 'Simulated E-Wallet',
    );
    const system = await post(paymentsPath, tourist, {
      paymentMethodId: systemMethod.id,
      paymentModeId: systemMode.id,
      amount: '25.00',
    });
    await post(paymentsPath + '/' + system.id + '/status', tourist, {
      status: 'Paid',
    });
    assert.equal(
      (await call(paymentsPath, 200, { token: tourist })).balance,
      '400.00',
    );
    await post(paymentPath + '/status', provider, { status: 'Refunded' });
    assert.equal(
      (await call(paymentsPath, 200, { token: tourist })).balance,
      '500.00',
    );
  } finally {
    await post('/commission-rates', admin, {
      ratePercentage: String(currentRate),
    });
  }
  console.log(
    'Simulated payments, authorization, allocation, overpayment and refund passed.',
  );

  const past = await post('/external-booking-requests', tourist, {
    ...requestBody,
    externalReference: 'PAST-' + run,
    scheduledDate: daysFromNow(-2),
  });
  const finished = await post(
    `/external-booking-requests/${past.id}/review`,
    provider,
    { status: 'Approved' },
  );
  const finishedPath = '/bookings/' + finished.booking_id;
  await post(finishedPath + '/feedback', tourist, { rating: 5 }, 409);
  await post(finishedPath + '/status', provider, { status: 'Completed' });
  await post(finishedPath + '/feedback', tourist, {
    rating: 5,
    comments: 'Smoke test only',
  });
  await post(finishedPath + '/feedback', tourist, { rating: 5 }, 409);
  assert.equal(
    (await call(finishedPath + '/feedback', 200, { token: provider })).rating,
    5,
  );
  const [notification] = await call('/notifications', 200, { token: tourist });
  await post(
    '/notifications/' + notification.id + '/read',
    outsider,
    undefined,
    404,
  );
  assert.ok(
    (await post('/notifications/' + notification.id + '/read', tourist))
      .read_at,
  );
  await post(disruptionPath + '/review', admin, { status: 'Resolved' });
  console.log(
    'Feedback, notification ownership and disruption resolution passed.',
  );
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
