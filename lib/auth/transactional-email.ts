/** Table layout and inline styles keep transactional mail usable without remote assets or CSS. */
export function transactionalEmail(input: {
  locale: 'en' | 'et';
  title: string;
  introduction: string;
  action: string;
  url: string;
  expiry: string;
  guidance: string;
  security: string;
  recipient: string;
  footer: string;
}) {
  const escape = (value: string) => value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[character]!);
  const { locale, title, introduction, action, url, expiry, guidance, security, recipient, footer } = input;
  return {
    // Plain-text clients need the complete secure link. HTML shows only its action label.
    text: `${title}\n\n${introduction}\n\n${action}:\n${url}\n\n${expiry}\n\n${guidance}\n\n${security}\n\n${recipient}\n${footer}`,
    html: `<!doctype html>
<html lang="${locale}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escape(title)}</title></head>
<body style="margin:0;padding:0;background-color:#f4f4f5;color:#18181b;font-family:Arial,Helvetica,sans-serif;-webkit-text-size-adjust:100%">
<div style="display:none;max-height:0;overflow:hidden;mso-hide:all">${escape(introduction)}</div>
<table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color:#f4f4f5"><tr><td align="center" style="padding:32px 16px">
<table role="presentation" width="560" cellspacing="0" cellpadding="0" style="width:100%;max-width:560px;table-layout:fixed">
<tr><td style="padding:0 0 24px;font-size:24px;font-weight:700;letter-spacing:-1px">Staatus<span style="color:#52525b">.</span></td></tr>
<tr><td style="padding:32px 24px;background-color:#fafafa;overflow-wrap:anywhere;word-wrap:break-word;border:1px solid #e4e4e7;border-radius:12px">
<h1 style="margin:0 0 20px;font-size:26px;line-height:1.25;letter-spacing:-0.5px">${escape(title)}</h1>
<p style="margin:0 0 24px;font-size:16px;line-height:1.6">${escape(introduction)}</p>
<table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#18181b" style="border-radius:6px;text-align:center"><a href="${escape(url)}" style="display:inline-block;padding:14px 24px;border:1px solid #18181b;border-radius:6px;background-color:#18181b;color:#fafafa;font-size:16px;font-weight:600;text-decoration:none;mso-padding-alt:0"><!--[if mso]><i style="mso-font-width:150%;mso-text-raise:21pt" hidden>&emsp;</i><![endif]--><span style="mso-text-raise:10pt">${escape(action)}</span><!--[if mso]><i style="mso-font-width:150%" hidden>&emsp;&#8203;</i><![endif]--></a></td></tr></table>
<p style="margin:16px 0 24px;font-size:13px;line-height:1.6;color:#52525b">${escape(expiry)}</p>
<p style="margin:0 0 24px;font-size:14px;line-height:1.6">${escape(guidance)}</p>
<p style="margin:0;padding-top:24px;border-top:1px solid #e4e4e7;font-size:13px;line-height:1.6;color:#52525b">${escape(security)}</p>
</td></tr>
<tr><td style="padding:20px 0;font-size:12px;line-height:1.6;color:#52525b;overflow-wrap:anywhere">${escape(recipient)}<br>${escape(footer)}</td></tr>
</table></td></tr></table></body></html>`,
  };
}
