export type ListingPaymentPageState = 'success' | 'pending' | 'failed' | 'cancelled' | 'unknown';

const escapeHtml = (value: string): string =>
  value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');

const COPY: Record<ListingPaymentPageState, { icon: string; heading: string; body: (title: string) => string; tone: string }> = {
  success: {
    icon: '✓',
    heading: 'Payment successful',
    body: (title) => (title ? `Your ad “${title}” is now live on Unyva.` : 'Your ad is now live on Unyva.'),
    tone: '#10b981',
  },
  pending: {
    icon: '…',
    heading: 'Payment processing',
    body: () => 'We are waiting for Paystack to confirm your payment. Your ad will go live automatically once it is confirmed.',
    tone: '#F7941D',
  },
  failed: {
    icon: '!',
    heading: 'Payment not completed',
    body: () => 'Your ad is saved but not live yet. You can try again from My Listings → Awaiting payment.',
    tone: '#ef4444',
  },
  cancelled: {
    icon: '×',
    heading: 'Payment cancelled',
    body: () => 'No money was taken. Your ad is saved under My Listings → Awaiting payment whenever you are ready.',
    tone: '#6b7280',
  },
  unknown: {
    icon: '?',
    heading: 'Payment not found',
    body: () => 'We could not find this payment. Please return to the app and check My Listings.',
    tone: '#6b7280',
  },
};

export const renderListingPaymentResultPage = (options: {
  state: ListingPaymentPageState;
  listingTitle?: string | null;
  appLink: string;
}): string => {
  const copy = COPY[options.state];
  const title = escapeHtml(options.listingTitle ?? '');
  const appLink = escapeHtml(options.appLink);
  // Embedded in a <script> block: JSON-encode, then neutralise "</" sequences.
  const appLinkJs = JSON.stringify(options.appLink).replace(/</g, '\\u003c');

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>Unyva · ${escapeHtml(copy.heading)}</title>
  <style>
    * { box-sizing: border-box; }
    body {
      margin: 0;
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 24px 16px;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #fff7ed;
      color: #1f2937;
    }
    .card {
      width: 100%;
      max-width: 420px;
      background: #ffffff;
      border-radius: 20px;
      padding: 32px 24px;
      text-align: center;
      box-shadow: 0 10px 30px rgba(0, 0, 0, 0.08);
    }
    .logo { width: 56px; height: 56px; border-radius: 14px; margin-bottom: 20px; }
    .icon {
      width: 64px;
      height: 64px;
      margin: 0 auto 16px;
      border-radius: 50%;
      background: ${copy.tone};
      color: #ffffff;
      font-size: 32px;
      font-weight: 700;
      line-height: 64px;
    }
    h1 { font-size: 24px; margin: 0 0 12px; }
    p { font-size: 16px; line-height: 1.5; color: #4b5563; margin: 0 0 28px; }
    .button {
      display: block;
      width: 100%;
      padding: 16px;
      border-radius: 12px;
      background: #F7941D;
      color: #ffffff;
      font-size: 17px;
      font-weight: 700;
      text-decoration: none;
    }
    .hint { font-size: 13px; color: #9ca3af; margin: 16px 0 0; }
  </style>
</head>
<body>
  <main class="card">
    <img class="logo" src="/unyva-logo.png" alt="Unyva" />
    <div class="icon">${copy.icon}</div>
    <h1>${escapeHtml(copy.heading)}</h1>
    <p>${copy.body(title)}</p>
    <a class="button" href="${appLink}">Return to Unyva</a>
    <p class="hint">If the app doesn't open, switch back to Unyva — your payment status updates automatically.</p>
  </main>
  <script>
    setTimeout(function () { window.location.href = ${appLinkJs}; }, 1500);
  </script>
</body>
</html>`;
};
