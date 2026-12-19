//! 在线目录的令牌与私有缓存加密。凭据仅存入 Windows 凭据管理器，不能进入库快照或通过 IPC 读回。
//! @author ahui
use super::Source;
use ring::{
    aead::{Aad, LessSafeKey, Nonce, UnboundKey, AES_256_GCM, NONCE_LEN},
    digest::{digest, Digest, SHA256},
    rand::{SecureRandom, SystemRandom},
};
use zeroize::Zeroizing;

const VAULT: &str = "无法访问系统凭据管理器，请检查当前 Windows 用户权限";
pub(super) const MISSING: &str = "AUTH:请重新填写此来源的只读访问令牌";
const KEY_LEN: usize = 32;
const BAD_CACHE: &str = "该来源的缓存已失效，请重新刷新";

#[cfg(not(test))]
type VaultEntry = keyring::Entry;
// 测试线程独享内存凭据，编译测试目标时完全移除系统凭据入口，失败和回滚用例不接触真实用户。
#[cfg(test)]
type VaultEntry = std::rc::Rc<keyring::Entry>;

/// 每次更换令牌生成新密钥。两个来源即使使用同一个令牌也无法解密彼此的缓存。
/// 二进制凭据格式为 32 字节密钥加可打印 ASCII 令牌，密钥不由令牌推导。
pub(super) struct Secret(Zeroizing<Vec<u8>>);

/// 只在本次连接测试与保存之间有效。保留令牌指纹和临时缓存密钥，不保留可发送的令牌。
/// 编辑取消、切换身份或退出进程即丢弃，测试本身不会创建 Windows 凭据。
pub(super) struct TestCredential {
    fingerprint: Digest,
    cipher: LessSafeKey,
}

impl TestCredential {
    /// 当前输入需与测试时一致。测试与正式保存可能分配不同的来源 ID 和随机密钥，
    /// 因而先用测试身份验证密文，再按最终身份重新封装，绝不跨账号直接搬运密文。
    pub(super) fn rebind(
        &self,
        test_id: &str,
        id: &str,
        key: &Secret,
        bytes: &mut Vec<u8>,
    ) -> Result<(), String> {
        if self.fingerprint.as_ref() != digest(&SHA256, key.token()?.as_bytes()).as_ref() {
            return Err(super::STALE.into());
        }
        Secret::decrypt(&self.cipher, test_id, bytes)?;
        key.seal(id, bytes)
    }
}

impl Secret {
    /// 与表单使用相同的可见 ASCII 规则，空格输入不能被解释为留空并意外沿用原凭据。
    pub fn new(token: &str) -> Result<Self, String> {
        if token.is_empty() || token.len() > 1024 || !token.bytes().all(|b| b.is_ascii_graphic()) {
            return Err("TOKEN:令牌应为 1 至 1024 个可见 ASCII 字符，不含空格".into());
        }
        let mut bytes = Zeroizing::new(vec![0; KEY_LEN + token.len()]);
        SystemRandom::new()
            .fill(&mut bytes[..KEY_LEN])
            .map_err(|_| VAULT)?;
        bytes[KEY_LEN..].copy_from_slice(token.as_bytes());
        Ok(Self(bytes))
    }

    /// 凭据可能由外部工具修改。读取时重新检查长度，拒绝无效请求头。
    pub fn token(&self) -> Result<&str, String> {
        let bytes = self.0.get(KEY_LEN..).ok_or(MISSING)?;
        if bytes.is_empty() || bytes.len() > 1024 || !bytes.iter().all(u8::is_ascii_graphic) {
            return Err(MISSING.into());
        }
        std::str::from_utf8(bytes).map_err(|_| MISSING.into())
    }

    fn key(&self) -> Result<LessSafeKey, String> {
        let raw = self.0.get(..KEY_LEN).ok_or(MISSING)?;
        Ok(LessSafeKey::new(
            UnboundKey::new(&AES_256_GCM, raw).map_err(|_| MISSING)?,
        ))
    }

    /// 不让编辑会话在测试请求结束后继续持有明文令牌。
    pub(super) fn test_credential(&self) -> Result<TestCredential, String> {
        Ok(TestCredential {
            fingerprint: digest(&SHA256, self.token()?.as_bytes()),
            cipher: self.key()?,
        })
    }

    /// 使用独立随机 nonce，来源 ID 作为认证附加数据。仅密文、认证标签和 nonce 落盘。
    pub fn seal(&self, id: &str, bytes: &mut Vec<u8>) -> Result<(), String> {
        let mut nonce = [0; NONCE_LEN];
        SystemRandom::new().fill(&mut nonce).map_err(|_| VAULT)?;
        self.key()?
            .seal_in_place_append_tag(
                Nonce::assume_unique_for_key(nonce),
                Aad::from(id.as_bytes()),
                bytes,
            )
            .map_err(|_| "无法加密私有目录缓存")?;
        bytes.extend_from_slice(&nonce);
        Ok(())
    }

    /// 密钥缺失、来源不符或密文损坏时绝不按明文回退，允许用户从原来源重新下载。
    pub fn open(&self, id: &str, bytes: &mut Vec<u8>) -> Result<(), String> {
        Self::decrypt(&self.key()?, id, bytes)
    }

    /// 测试暂存与正式缓存使用相同的认证解密，认证失败时禁止回退到明文。
    fn decrypt(cipher: &LessSafeKey, id: &str, bytes: &mut Vec<u8>) -> Result<(), String> {
        let end = bytes.len().checked_sub(NONCE_LEN).ok_or(BAD_CACHE)?;
        let nonce = Nonce::try_assume_unique_for_key(&bytes[end..]).map_err(|_| BAD_CACHE)?;
        let len = cipher
            .open_in_place(nonce, Aad::from(id.as_bytes()), &mut bytes[..end])
            .map_err(|_| BAD_CACHE)?
            .len();
        bytes.truncate(len);
        Ok(())
    }
}

impl Source {
    /// 将凭据限定到本地来源、规范地址和认证方式。即便配置被手动换成另一个地址，也无法借用原凭据。
    fn vault(&self) -> Result<VaultEntry, String> {
        if !cfg!(any(windows, test)) {
            return Err("当前平台不支持私有来源的系统凭据存储".into());
        }
        let identity = format!("{}\n{:?}\n{}", self.id, self.auth, self.url);
        let account: String = digest(&SHA256, identity.as_bytes())
            .as_ref()
            .iter()
            .map(|b| format!("{b:02x}"))
            .collect();
        #[cfg(not(test))]
        {
            keyring::Entry::new("com.ahui.agenttips.online", &account).map_err(|_| VAULT.into())
        }
        #[cfg(test)]
        {
            thread_local! {
                static ENTRIES: std::cell::RefCell<std::collections::HashMap<String, VaultEntry>> =
                    std::cell::RefCell::default();
            }
            ENTRIES.with(|entries| {
                Ok(entries
                    .borrow_mut()
                    .entry(account)
                    .or_insert_with(|| {
                        VaultEntry::new(keyring::Entry::new_with_credential(Box::<
                            keyring::mock::MockCredential,
                        >::default(
                        )))
                    })
                    .clone())
            })
        }
    }

    fn stored_secret(&self) -> Result<Option<Secret>, String> {
        if !self.private() {
            return Ok(None);
        }
        match self.vault()?.get_secret() {
            Ok(bytes) => Ok(Some(Secret(Zeroizing::new(bytes)))),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err(VAULT.into()),
        }
    }

    /// 匿名来源不会访问凭据管理器。私有来源即使保留了密钥前缀，令牌丢失或损坏时也不得解密旧目录。
    pub(super) fn secret(&self) -> Result<Option<Secret>, String> {
        let saved = self.stored_secret()?;
        if self.private() {
            saved.as_ref().ok_or(MISSING)?.token()?;
        }
        Ok(saved)
    }

    fn write_secret(&self, secret: Option<&Secret>) -> Result<(), String> {
        let entry = self.vault()?;
        match secret {
            Some(value) => entry.set_secret(&value.0).map_err(|_| VAULT.into()),
            None => match entry.delete_credential() {
                Ok(()) | Err(keyring::Error::NoEntry) => Ok(()),
                Err(_) => Err(VAULT.into()),
            },
        }
    }
}

/// 单实例内由来源配置互斥量串行化。SQLite 事务先准备好配置及缓存删除，再改凭据并提交。
/// Windows 凭据管理器不参与 SQL 事务，因此提交异常时需执行补偿并明确报告补偿失败。
pub(super) fn commit_change(
    previous: Option<&Source>,
    replacement: Option<(&Source, &Secret)>,
    commit: impl FnOnce() -> Result<(), String>,
) -> Result<(), String> {
    let old = previous.filter(|source| source.private());
    let backup = old.map(Source::stored_secret).transpose()?.flatten();
    let same = old.is_some_and(|a| replacement.is_some_and(|(b, _)| a.id == b.id));
    if let Some((new, secret)) = replacement {
        new.write_secret(Some(secret))?;
    }
    let result = (|| {
        if let Some(source) = old.filter(|_| !same) {
            source.write_secret(None)?;
        }
        commit()
    })();
    if result.is_err() {
        let undo_new = replacement
            .filter(|_| !same)
            .map(|(new, _)| new.write_secret(None))
            .transpose();
        let undo_old = old
            .map(|source| source.write_secret(backup.as_ref()))
            .transpose();
        if undo_new.is_err() || undo_old.is_err() {
            return Err("配置未保存，系统凭据未能完整还原，请重新核对访问令牌".into());
        }
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn private_cache_is_bound_to_source_and_key() {
        let key = Secret::new("example").unwrap();
        let text = "私有提示词".as_bytes().to_vec();
        let mut encrypted = text.clone();
        key.seal("a", &mut encrypted).unwrap();
        assert!(!encrypted.windows(text.len()).any(|v| v == text));
        assert!(key.open("b", &mut encrypted.clone()).is_err());
        assert!(Secret::new("example")
            .unwrap()
            .open("a", &mut encrypted.clone())
            .is_err());
        let mut damaged = encrypted.clone();
        damaged[0] ^= 1;
        assert!(key.open("a", &mut damaged).is_err());
        key.open("a", &mut encrypted).unwrap();
        assert_eq!(text, encrypted);
    }

    #[test]
    fn failed_commit_restores_encrypted_identity_and_discards_replacement() {
        let mut old = Source::builtin();
        old.id = uuid::Uuid::new_v4().to_string();
        old.auth = super::super::Auth::Bearer;
        let original = Secret::new("first").unwrap();
        old.write_secret(Some(&original)).unwrap();
        let fresh = Secret::new("second").unwrap();
        let fail = || Err("fixture".to_owned());
        assert!(commit_change(Some(&old), Some((&old, &fresh)), fail).is_err());
        assert!(old.secret().unwrap().unwrap().0 == original.0);
        let mut next = old.clone();
        next.id = uuid::Uuid::new_v4().to_string();
        assert!(commit_change(Some(&old), Some((&next, &fresh)), fail).is_err());
        assert!(next.stored_secret().unwrap().is_none());
        assert!(old.secret().unwrap().unwrap().0 == original.0);
        assert!(commit_change(Some(&old), None, fail).is_err());
        assert!(old.secret().unwrap().unwrap().0 == original.0);
    }

    #[test]
    fn rejects_invalid_headers_and_truncated_credentials() {
        for value in [
            "",
            " ",
            "a b",
            " leading",
            "ending\n",
            "x\r\ny",
            "中文",
            &"a".repeat(1025),
        ] {
            assert!(Secret::new(value).is_err());
        }
        assert!(Secret(Zeroizing::new(vec![0])).token().is_err());
        let mut truncated = Secret::new("example").unwrap();
        truncated.0.truncate(KEY_LEN);
        assert_eq!(truncated.token().unwrap_err(), MISSING);
    }
}
