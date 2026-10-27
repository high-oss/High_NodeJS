// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import { afterEach, describe, expect, it } from 'vitest';
import { HighClient } from '../src/client.js';
import { json, startServer, type TestServer } from './server.js';

let server: TestServer;
afterEach(async () => { await server?.close(); });

const clientFor = (s: TestServer) => new HighClient({ baseUrl: s.baseUrl, accessToken: 'tok' });
const ok = (data: unknown) => ({ requestId: 'r', data });

describe('profile resource', () => {
  it('get returns the unwrapped profile from GET /profile with the bearer token', async () => {
    server = await startServer((_req, res) => json(res, 200, ok({
      clientId: 'HS1234', name: 'Asha Verma', email: 'asha.verma@example.com', mobile: '9876543210',
      pan: 'XXXXXX234F', aadhaar: 'XXXXXXXX9012', depository: 'CDSL', boCode: '1208160000123456',
      dpCode: '12081600', isPOAApproved: true, isNRI: false, isMTFEnabled: true,
      segmentsAllowed: ['NSE_CASH', 'NSE_FNO'],
      address: { address: '12, MG Road', city: 'Bengaluru', state: 'Karnataka', pinCode: '560001' },
      bankAccounts: [{ bankName: 'HDFC Bank', accountNumber: 'XXXXXX4321', ifscCode: 'HDFC0000001', branch: 'MG Road', isPrimary: true }],
    })));
    const profile = await clientFor(server).profile.get();
    expect(profile.clientId).toBe('HS1234');
    expect(profile.isMTFEnabled).toBe(true);
    expect(profile.address.pinCode).toBe('560001');
    expect(profile.bankAccounts[0]!.isPrimary).toBe(true);
    expect(server.requests[0]!.method).toBe('GET');
    expect(server.requests[0]!.url).toBe('/v1/profile');
    expect(server.requests[0]!.headers['authorization']).toMatch(/^Bearer /);
  });
});
