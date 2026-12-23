import { mailProbe } from '../src/server/mail-delivery'
if (!(await mailProbe())) throw Error('签名验证失败，未发送邮件')
console.log('MAIL_SIGNATURE_OK')
