import { arg, emit, stringOpt, textArg, UsageError, type Command, type Context } from '../command'
import { keyValue } from '../format'

const status = async (ctx: Context) => emit(ctx, await ctx.client.get('/api/mail'), keyValue)

export const mailCommands: Command[] = [
  { path: ['mail'], summary: 'Show whether email is set up, the From address and where links in mail point', run: status },
  { path: ['mail', 'status'], summary: 'Show whether email is set up, the From address and where links in mail point', run: status },
  {
    path: ['mail', 'test'],
    summary: 'Send a test email now (default: to you when signed in)',
    options: { to: { type: 'string', description: 'address to send the test to', placeholder: 'EMAIL' } },
    run: async (ctx) => {
      const to = stringOpt(ctx, 'to')
      emit(ctx, await ctx.client.post('/api/mail/test', to === undefined ? {} : { to }), (result) => `Sent a test email to ${String((result as { to: unknown }).to)}.\n`)
    },
  },
  {
    path: ['mail', 'set-from'],
    args: ['address'],
    summary: 'Set the From address, like "Shikidan <noreply@example.com>" (its domain must be verified in Resend)',
    run: async (ctx) => emit(ctx, await ctx.client.post('/api/secrets', { mailFrom: arg(ctx, 'address') }), () => 'Saved the From address.\n'),
  },
  {
    path: ['mail', 'set-key'],
    args: ['key'],
    summary: 'Set the Resend API key (key - reads stdin, keeps it out of shell history)',
    run: async (ctx) => {
      const key = await textArg(ctx, 'key')
      if (key === '') throw new UsageError('the key is empty')
      emit(ctx, await ctx.client.post('/api/secrets', { resendApiKey: key }), () => 'Saved the Resend key.\n')
    },
  },
  {
    path: ['mail', 'clear'],
    summary: 'Remove the Resend key and the From address; Shikidan stops sending email',
    run: async (ctx) => emit(ctx, await ctx.client.post('/api/secrets', { resendApiKey: null, mailFrom: null }), () => 'Cleared the email settings.\n'),
  },
]
