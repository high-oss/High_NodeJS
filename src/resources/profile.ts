// Copyright (c) 2026 Truestock
// SPDX-License-Identifier: MIT

import type { components } from '../../generated/openapi.js';
import type { ResolvedConfig } from '../config.js';
import { request } from '../http.js';

type Schemas = components['schemas'];

export class ProfileResource {
  constructor(private readonly config: ResolvedConfig) {}

  /**
   * The account holder's identity, demat and bank details. PAN, Aadhaar and
   * bank account numbers are masked to their last four characters.
   */
  get(signal?: AbortSignal): Promise<Schemas['Profile']> {
    return request(this.config, { method: 'GET', path: '/profile', auth: 'bearer', signal });
  }
}
