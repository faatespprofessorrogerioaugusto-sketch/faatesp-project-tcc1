export default async function handler(req: any, res: any) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const {
    to,
    subject,
    body,
    directPdfUrl,
    pdfBase64,
    pdfFilename,
    studentName,
    grade,
    customSmtp
  } = req.body || {};

  const targetEmail = (to || '').trim();
  if (!targetEmail || !targetEmail.includes('@')) {
    return res.status(400).json({
      success: false,
      sent: false,
      message: 'E-mail destinatário inválido ou não informado.'
    });
  }

  const resendApiKey = customSmtp?.resendApiKey || process.env.RESEND_API_KEY;
  const smtpFrom = customSmtp?.from || process.env.SMTP_FROM || 'FAATESP TCC <orientacao@faatesp.edu.br>';

  const escapedBody = (body || `Olá ${studentName || 'Aluno'}, sua ficha de TCC corrigida foi anexada.`)
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');

  const htmlBody = `
    <div style="font-family: Arial, sans-serif; max-width: 640px; margin: 0 auto; border: 1px solid #cbd5e1; border-radius: 12px; overflow: hidden; color: #1e293b; background-color: #ffffff;">
      <div style="background: linear-gradient(135deg, #064e3b 0%, #059669 100%); color: white; padding: 22px; text-align: center;">
        <h2 style="margin: 0; font-size: 19px;">Faculdade de Tecnologia FAATESP</h2>
        <p style="margin: 4px 0 0 0; font-size: 13px; opacity: 0.92;">Ficha de Orientação e Parecer de TCC</p>
      </div>
      <div style="padding: 24px;">
        <p style="font-size: 14px; line-height: 1.6; white-space: pre-wrap; color: #334155;">${escapedBody}</p>
        ${directPdfUrl ? `
          <div style="margin: 26px 0; text-align: center;">
            <a href="${directPdfUrl}" target="_blank" style="background-color: #059669; color: #ffffff; padding: 14px 28px; font-size: 14px; font-weight: bold; text-decoration: none; border-radius: 10px; display: inline-block; box-shadow: 0 4px 12px rgba(5,150,105,0.28);">
              📄 Baixar Ficha em PDF
            </a>
          </div>
          <p style="font-size: 11px; color: #64748b; text-align: center;">
            Link direto: <a href="${directPdfUrl}" target="_blank" style="color: #059669; word-break: break-all;">${directPdfUrl}</a>
          </p>
        ` : ''}
      </div>
      <div style="background-color: #f1f5f9; padding: 12px; text-align: center; font-size: 11px; color: #64748b; border-top: 1px solid #e2e8f0;">
        FAATESP • Faculdade Álvares de Azevedo — Sistema Integrado de TCC
      </div>
    </div>
  `;

  // 1. Try Resend REST API (ideal for Vercel Serverless, port 443 HTTPS)
  if (resendApiKey) {
    try {
      const attachments: any[] = [];
      if (pdfBase64) {
        attachments.push({
          filename: pdfFilename || 'Ficha_TCC_Oficial.pdf',
          content: pdfBase64.replace(/^data:application\/pdf;base64,/, '')
        });
      }

      const resendResponse = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          from: smtpFrom.includes('@') ? smtpFrom : 'FAATESP TCC <onboarding@resend.dev>',
          to: [targetEmail],
          subject: subject || 'FICHA DE ORIENTAÇÃO - FAATESP',
          text: body || `Olá ${studentName || 'Aluno'}, sua ficha de TCC corrigida foi anexada.`,
          html: htmlBody,
          attachments
        })
      });

      const resendData = await resendResponse.json();
      if (resendResponse.ok) {
        return res.status(200).json({
          success: true,
          sent: true,
          provider: 'resend',
          message: `✉️ E-mail oficial com PDF entregue com sucesso via Resend API para ${targetEmail}!`
        });
      } else {
        console.warn('Erro Resend:', resendData);
      }
    } catch (resendErr: any) {
      console.warn('Falha Resend:', resendErr);
    }
  }

  // 2. Check if SMTP is configured
  const smtpHost = customSmtp?.host || process.env.SMTP_HOST;
  const smtpPort = Number(customSmtp?.port || process.env.SMTP_PORT || 587);
  const smtpUser = customSmtp?.user || process.env.SMTP_USER;
  const smtpPass = customSmtp?.pass || process.env.SMTP_PASS;

  if (smtpHost && smtpUser && smtpPass) {
    try {
      const nodemailer = await import('nodemailer');
      const isSecure = smtpPort === 465;
      const transporter = nodemailer.createTransport({
        host: smtpHost,
        port: smtpPort,
        secure: isSecure,
        auth: {
          user: smtpUser,
          pass: smtpPass
        },
        connectionTimeout: 10000,
        greetingTimeout: 8000,
        socketTimeout: 12000,
        tls: {
          rejectUnauthorized: false
        }
      });

      const attachments: any[] = [];
      if (pdfBase64) {
        const clean = pdfBase64.replace(/^data:application\/pdf;base64,/, '');
        attachments.push({
          filename: pdfFilename || 'Ficha_TCC_Oficial.pdf',
          content: Buffer.from(clean, 'base64'),
          contentType: 'application/pdf'
        });
      }

      await transporter.sendMail({
        from: smtpFrom,
        to: targetEmail,
        subject: subject || 'FICHA DE ORIENTAÇÃO - FAATESP',
        text: body || `Olá ${studentName || 'Aluno'}, sua ficha de TCC corrigida foi anexada.`,
        html: htmlBody,
        attachments
      });

      return res.status(200).json({
        success: true,
        sent: true,
        message: `✉️ E-mail com PDF entregue com sucesso via SMTP para ${targetEmail}!`
      });
    } catch (smtpErr: any) {
      console.error('Erro ao enviar via SMTP:', smtpErr);
      return res.status(200).json({
        success: false,
        sent: false,
        error: smtpErr?.message,
        message: `Falha na entrega via SMTP (${smtpHost}): ${smtpErr?.message || 'Erro de autenticação'}. Verifique host e senha de app.`
      });
    }
  }

  return res.status(200).json({
    success: false,
    sent: false,
    needsConfig: true,
    message: `Envio direto por servidor requer configuração de SMTP (como Gmail com senha de app). Utilize as opções de envio via Gmail/Outlook ou configure o SMTP.`
  });
}
