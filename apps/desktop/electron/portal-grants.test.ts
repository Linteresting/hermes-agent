import { describe, expect, it } from 'vitest'

import { createPortalGrants } from './portal-grants'

const REQUEST = {
  accounts: [{ id: 'acct_1', label: 'work', mailbox: 'sid@example.com' }],
  agent: { id: 'inst_1', name: 'soc2-violator' },
  connector: 'gmail',
  permissions: { delete: false, read: true, watch: false, write: false },
  request_id: 'gr_1',
  status: 'pending'
}

/** A Portal that serves the human routes to the person's login and to nobody else. */
function portal({ token = 'person', answered = false }: { answered?: boolean; token?: null | string } = {}) {
  const calls: string[] = []
  const opened: string[] = []

  const grants = createPortalGrants({
    accessToken: async () => token,
    openExternal: async url => void opened.push(url),
    portalBaseUrl: () => 'https://portal.test',
    request: async (url, { bearer, body, method }) => {
      calls.push(`${method} ${url.replace('https://portal.test/api/v1/grants/requests', '')} ${JSON.stringify(body)}`)

      if (bearer !== 'person') {
        throw Object.assign(new Error('403'), { statusCode: 403 })
      }

      if (method === 'POST' && answered) {
        throw Object.assign(new Error('409'), { statusCode: 409 })
      }

      return method === 'POST'
        ? { status: url.endsWith('/deny') ? 'denied' : 'approved' }
        : { ...REQUEST, status: answered ? 'denied' : 'pending' }
    }
  })

  return { calls, grants, opened }
}

const approval = { accountId: 'acct_1', permissions: REQUEST.permissions, requestId: 'gr_1' }

describe('portal grants', () => {
  it('reads the accounts and approves one with the login of the person', async () => {
    const { calls, grants } = portal()

    expect(await grants.read('gr_1')).toMatchObject({
      request: { accounts: [{ id: 'acct_1' }], agentName: 'soc2-violator', connector: 'gmail' }
    })
    expect(await grants.approve(approval)).toBe('approved')
    expect(calls.at(-1)).toBe(
      `POST /gr_1/approve ${JSON.stringify({ account_id: 'acct_1', permissions: REQUEST.permissions })}`
    )
  })

  it('says so when this app is signed out, and approves nothing', async () => {
    const { calls, grants } = portal({ token: null })

    expect(await grants.read('gr_1')).toEqual({ kind: 'signed-out' })
    await expect(grants.approve(approval)).rejects.toThrow('Sign in')
    expect(calls).toEqual([])
  })

  it('leaves the answer to the browser when the login may not approve', async () => {
    expect(await portal({ token: 'login from before grants:approve' }).grants.read('gr_1')).toEqual({
      kind: 'signed-out'
    })
  })

  it('reports the answer that stands when someone else answered first', async () => {
    expect(await portal({ answered: true }).grants.approve(approval)).toBe('denied')
  })

  it('opens the page of a request on its own Portal, and nothing that is not a request id', async () => {
    const { grants, opened } = portal({ token: null })

    expect(await grants.openPage('gr_1')).toBe('opened')

    for (const id of ['https://evil.test/grants/gr_1', '//evil.test', '../login', '@evil.test', undefined]) {
      await expect(grants.openPage(id)).rejects.toThrow('Not an access request id')
    }

    expect(opened).toEqual(['https://portal.test/grants/gr_1'])
  })

  it.each([
    ['https://portal.test/grants/gr_1', 'opened'],
    ['https://staging.portal.test/grants/gr_1', 'other-portal'],
    ['https://portal.test.evil.test/grants/gr_1', 'other-portal'],
    ['not an address', 'other-portal']
  ])('opens nothing for a request on another Portal (%s)', async (address, outcome) => {
    const { grants, opened } = portal({ token: null })

    expect(await grants.openPage('gr_1', address)).toBe(outcome)
    expect(opened).toEqual(outcome === 'opened' ? ['https://portal.test/grants/gr_1'] : [])
  })

  it('sends the login only to a request id, never to a path', async () => {
    const { calls, grants } = portal()

    await expect(grants.read('../../../connectors/policy')).rejects.toThrow('Not an access request id')
    expect(calls).toEqual([])
  })
})
