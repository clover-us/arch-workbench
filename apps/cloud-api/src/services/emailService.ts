import nodemailer from 'nodemailer';
import type { EmailOtpPurpose } from '../../../../src/core/storage/cloudContract';
import type { CloudApiConfig } from '../config';

export interface EmailDelivery {
  to: string;
  purpose: EmailOtpPurpose;
  code: string;
  sentVia: 'smtp' | 'console';
}

export interface EmailSender {
  sendOtp(to: string, code: string, purpose: EmailOtpPurpose): Promise<EmailDelivery>;
}

export function createEmailSender(config: CloudApiConfig): EmailSender {
  const hasSmtp = config.smtpHost !== '';
  const transporter = hasSmtp
    ? nodemailer.createTransport({
        host: config.smtpHost,
        port: config.smtpPort,
        secure: config.smtpPort === 465,
        ...(config.smtpUser !== ''
          ? { auth: { user: config.smtpUser, pass: config.smtpPass } }
          : {}),
      })
    : null;

  return {
    async sendOtp(to, code, purpose) {
      const subjectMap: Record<EmailOtpPurpose, string> = {
        register: 'ArchWeft Verification Code · 注册验证码',
        login: 'ArchWeft Sign-In Code · 登录验证码',
        reset: 'ArchWeft Password Reset Code · 重置密码验证码',
      };
      const text = [
        `Your ArchWeft verification code is: ${code}`,
        `您的 ArchWeft 验证码为：${code}（10 分钟内有效，请勿泄露给他人）。`,
      ].join('\n');

      if (transporter !== null) {
        await transporter.sendMail({
          from: config.smtpFrom,
          to,
          subject: subjectMap[purpose],
          text,
        });
        return { to, purpose, code, sentVia: 'smtp' };
      }

      // 本地无 SMTP 配置时打印至服务端日志，便于零外部依赖联调
      process.stdout.write(`[ArchWeft Email OTP] to=${to} purpose=${purpose} code=${code}\n`);
      return { to, purpose, code, sentVia: 'console' };
    },
  };
}
