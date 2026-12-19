//! 仅显式联网测试读取官方公开目录和教学示例，其他测试使用内存或独立临时库和回环服务。
//! @author ahui
use super::*;
use serde_json::json;

/// 回环服务器仅下发固定响应，不使用凭据、不经过用户配置，也不接触外部网络。
fn fixture(reply: &'static str) -> reqwest::RequestBuilder {
    use std::io::{Read, Write};
    let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let addr = listener.local_addr().unwrap();
    std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(3)))
            .unwrap();
        let mut bytes = [0u8; 4096];
        let n = stream.read(&mut bytes).unwrap();
        assert!(bytes[..n].starts_with(b"GET "));
        stream.write_all(reply.as_bytes()).unwrap();
    });
    super::super::client_builder(false)
        .no_proxy()
        .build()
        .unwrap()
        .get(format!("http://{addr}/catalog.json"))
}

#[test]
fn validates_transport_headers_and_status_codes() {
    tauri::async_runtime::block_on(async {
        let first = transport::fetch(
            fixture(concat!(
                "HTTP/1.1 200 OK\r\nETag: \"rev\"\r\nConnection: close\r\n\r\n",
                r#"{"schemaVersion":1,"prompts":[],"combinations":[]}"#,
            )),
            false,
            None,
        )
        .await
        .unwrap();
        assert_eq!(first.etag.as_deref(), Some("\"rev\""));
        let same = transport::fetch(
            fixture("HTTP/1.1 304 Not Modified\r\n\r\n"),
            false,
            Some(first),
        )
        .await
        .unwrap();
        assert_eq!(same.catalog["schemaVersion"], 1);
        assert_eq!(same.etag.as_deref(), Some("\"rev\""));
        let missing =
            transport::fetch(fixture("HTTP/1.1 304 Not Modified\r\n\r\n"), false, None).await;
        assert!(missing.is_err());
        let deny = transport::fetch(fixture("HTTP/1.1 403 Forbidden\r\n\r\n"), true, None).await;
        assert!(deny.err().unwrap().starts_with("AUTH:"));
        let redirect = transport::fetch(
            fixture("HTTP/1.1 307 Temporary Redirect\r\nLocation: /login\r\n\r\n"),
            false,
            None,
        )
        .await;
        assert!(redirect.err().unwrap().contains("重定向"));
        let too_big = transport::fetch(
            fixture("HTTP/1.1 200 OK\r\nContent-Length: 5242881\r\n\r\n"),
            false,
            None,
        )
        .await;
        assert!(too_big.err().unwrap().contains("5 MiB"));
        let unsupported = transport::fetch(
            fixture("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n{\"schemaVersion\":2}"),
            false,
            None,
        )
        .await;
        assert!(unsupported.err().unwrap().contains("版本"));
    })
}

/// 仅生成请求对象，不发送测试凭据。核对各平台互斥的认证头，避免随 URL 或调试输出泄漏。
#[test]
fn read_only_request_is_scoped_to_a_single_provider() {
    tauri::async_runtime::block_on(async {
        let mut source = Source::builtin();
        source.url =
            "https://api.github.com/repos/example/project/contents/catalog.json?ref=main".into();
        let key = Secret::new("example").unwrap();
        for (auth, header, expected) in [
            (Auth::Token, "authorization", "token example"),
            (Auth::Gitlab, "private-token", "example"),
            (Auth::Bearer, "authorization", "Bearer example"),
        ] {
            source.auth = auth;
            assert!(transport::request(&source, None, None).await.is_err());
            let request = transport::request(&source, Some(&key), Some("\"etag\""))
                .await
                .unwrap()
                .build()
                .unwrap();
            assert_eq!(request.method(), reqwest::Method::GET);
            assert_eq!(request.headers()[header], expected);
            assert!(request.headers()[header].is_sensitive());
            assert_eq!(request.headers()["if-none-match"], "\"etag\"");
            assert_eq!(
                request.headers()["accept"],
                "application/vnd.github.raw+json"
            );
            assert_eq!(request.url().as_str(), source.url);
        }
        source.auth = Auth::None;
        let request = transport::request(&source, Some(&key), None)
            .await
            .unwrap()
            .build()
            .unwrap();
        assert!(!request.headers().contains_key("authorization"));
        assert!(!request.headers().contains_key("private-token"));
    });
}

#[test]
fn cache_keeps_only_authorized_snapshots_and_rolls_back_invalid_edits() {
    let state = Online::new(":memory:".into());
    state
        .access(|s| {
            let input = serde_json::from_value(
                json!({"name":"研发组","url":"https://git.example/catalog.json","auth":"bearer"}),
            )
            .unwrap();
            let (catalog, _) = s.store.settings.prepare(input)?;
            let source = catalog.find(&catalog.current)?.clone();
            let secret = Secret::new("example")?;
            let original = Cache {
                catalog: json!({"revision":"local"}),
                checked_at: 5,
                etag: None,
            };
            let mut bytes = serde_json::to_vec(&original).unwrap();
            secret.seal(&source.id, &mut bytes)?;
            s.store.save_cache(&source, &bytes)?;
            assert!(s.store.cached(&source, None).is_err());
            assert!(s
                .store
                .cached(&source, Some(&Secret::new("other")?))?
                .is_none());
            assert_eq!(
                s.store.cached(&source, Some(&secret))?.unwrap().catalog,
                original.catalog
            );
            let mut broken = catalog;
            broken.current = "missing".into();
            assert!(s.replace(broken, None, None).is_err());
            assert_eq!(s.store.settings.current, "official");
            Ok(())
        })
        .unwrap();
}

#[test]
#[ignore = "仅在发布目录后手动验证公开 HTTPS 来源"]
fn live_official_directory() {
    let state = Online::new(":memory:".into());
    let response =
        tauri::async_runtime::block_on(refresh(&state, "official".into(), true)).unwrap();
    let result = serde_json::to_value(&response).unwrap();
    assert!(result["checkedAt"].is_u64());
    assert!(result["ticket"].is_u64());
    assert!(result.get("etag").is_none());
    let prompts = response.catalog["prompts"].as_array().unwrap();
    let visible = prompts
        .iter()
        .filter(|p| p["dependencyOnly"] != true)
        .count();
    let combos = response.catalog["combinations"].as_array().unwrap();
    assert!(visible > 0);
    assert!(prompts
        .iter()
        .all(|p| p["body"].as_str().is_some_and(|s| !s.trim().is_empty())));
    let ids: std::collections::HashSet<_> =
        prompts.iter().map(|p| p["id"].as_str().unwrap()).collect();
    assert_eq!(prompts.len(), ids.len());
    assert!(combos.iter().all(|c| c["ids"]
        .as_array()
        .unwrap()
        .iter()
        .all(|id| ids.contains(id.as_str().unwrap()))));
    println!(
        "Visible prompts: {visible}, dependencies: {}, combinations: {}",
        prompts.len() - visible,
        combos.len()
    );
    state
        .access(|session| {
            let source = Source::builtin();
            assert!(session.store.cached(&source, None)?.is_none());
            session.accept("official", response.ticket.unwrap())?;
            let saved = session.store.cached(&source, None)?.unwrap();
            assert_eq!(saved.catalog, response.catalog);
            println!(
                "Checked HTTPS source: {}, ETag: {}",
                source.url,
                saved.etag.is_some()
            );
            Ok(())
        })
        .unwrap();
    // 再读时允许服务端返回 200 或 304，界面都必须拿到可供完整校验的目录。
    let again = tauri::async_runtime::block_on(refresh(&state, "official".into(), false)).unwrap();
    assert!(again.catalog["prompts"].is_array());
}

/// 只用内存库和无需认证的公开教学文件，确保教程里的原始地址可以直接用于「测试连接」。
#[test]
#[ignore]
fn live_example_directory() {
    let state = Online::new(":memory:".into());
    let source = serde_json::from_value(json!({
        "name": "团队示例",
        "url": "https://raw.githubusercontent.com/ahuiyuchuan/agent-tips/main/docs/examples/catalog.json",
        "auth": "none"
    })).unwrap();
    let result =
        tauri::async_runtime::block_on(test_source(&state, source, None, "public-example".into()))
            .unwrap();
    let expected: serde_json::Value =
        serde_json::from_str(include_str!("../../../../docs/examples/catalog.json")).unwrap();
    assert_eq!(result.catalog, expected);
}

#[test]
fn only_validated_catalog_of_the_current_request_can_replace_cache() {
    let state = Online::new(":memory:".into());
    state
        .access(|s| {
            let source = Source::builtin();
            s.invalidate();
            let first = s.epoch;
            let original = Cache {
                catalog: json!({"revision":"first"}),
                checked_at: 1,
                etag: Some("\"one\"".into()),
            };
            s.pending = Some(serde_json::to_vec(&original).unwrap());
            assert!(s.accept("not-current", first).is_err());
            s.accept(&source.id, first)?;
            assert!(s.accept(&source.id, first).is_err());
            let previous = s.cancel.clone();
            s.invalidate();
            s.pending = Some(b"broken".to_vec());
            assert!(previous.is_cancelled());
            assert!(s.accept(&source.id, first).is_err());
            let pending = s.epoch;
            // 设置更新会撤销下载，即使用户刚好切回原始来源。
            let mut next = s.store.settings.clone();
            next.auto_refresh = false;
            s.replace(next, None, None)?;
            assert!(s.accept(&source.id, pending).is_err());
            assert_eq!(
                s.store.cached(&source, None)?.unwrap().catalog,
                original.catalog
            );
            let mut other = source.clone();
            other.url = "https://example.com/catalog.json".into();
            assert!(s.store.cached(&other, None)?.is_none());
            s.store.forget_cache(&source.id)?;
            assert!(s.store.cached(&source, None)?.is_none());
            Ok(())
        })
        .unwrap();
}

/// 隔离测试不读写系统凭据。内置恢复与失败操作保留下载，出厂恢复让平台无法再确认旧目录。
#[test]
fn factory_reset_expires_pending_download_only_after_commit() {
    use crate::database::ResetKind;
    let state = Online::new(":memory:".into());
    let (ticket, request) = state
        .access(|s| {
            s.invalidate();
            s.pending = Some(b"before".to_vec());
            Ok((s.epoch, s.cancel.clone()))
        })
        .unwrap();
    state
        .with_library_reset(ResetKind::Builtins, |_, settings| {
            assert!(settings.is_none());
            Ok(())
        })
        .unwrap();
    assert!(state
        .with_library_reset(ResetKind::Factory, |_, _| Err::<(), String>(
            "fixture".into()
        ))
        .is_err());
    assert!(!request.is_cancelled());
    state
        .with_library_reset(ResetKind::Factory, |_, settings| {
            assert!(settings.is_some());
            Ok(())
        })
        .unwrap();
    assert!(request.is_cancelled());
    assert_eq!(
        state.access(|s| s.accept("official", ticket)).unwrap_err(),
        STALE
    );
}

/// 仅使用内存数据库和进程内生成的测试密钥。旧请求、测试新令牌和普通超时不得清空原账号缓存。
#[test]
fn rejected_saved_credential_expires_only_the_matching_cache_and_pending_request() {
    let state = Online::new(":memory:".into());
    state
        .access(|s| {
            let source = serde_json::from_value(json!({
                "name":"测试目录","url":"https://git.example/team.json","auth":"gitlab"
            }))
            .unwrap();
            let (settings, _) = s.store.settings.prepare(source)?;
            let source = settings.find(&settings.current)?.clone();
            let secret = Secret::new("fixture")?;
            let mut bytes = serde_json::to_vec(&Cache {
                catalog: json!({"revision":"private"}),
                checked_at: 1,
                etag: None,
            })
            .unwrap();
            secret.seal(&source.id, &mut bytes)?;
            s.store.save_cache(&source, &bytes)?;
            let id = Some(source.id.as_str());
            let denied = || Err::<(), String>("AUTH:访问已失效".into());
            s.replace(settings, None, None)?;
            assert!(s.checked_auth(None, s.epoch, denied()).is_err());
            assert!(s
                .checked_auth(id, s.epoch, Err::<(), _>("超时".into()))
                .is_err());
            assert_eq!(
                s.checked_auth(id, s.epoch - 1, denied()).unwrap_err(),
                STALE
            );
            assert!(s.store.cached(&source, Some(&secret))?.is_some());

            let ticket = s.epoch;
            s.pending = Some(bytes.clone());
            assert!(s.checked_auth(id, ticket, denied()).is_err());
            assert!(s.accept(&source.id, ticket).is_err());
            assert!(s.store.cached(&source, Some(&secret))?.is_none());

            // 用户也可直接在抽屉中测试非当前来源，此时不能撤销当前来源的下载。
            let mut next = s.store.settings.clone();
            next.current = "official".into();
            s.replace(next, None, None)?;
            s.store.save_cache(&source, &bytes)?;
            let ticket = s.epoch;
            let cancel = s.cancel.clone();
            assert!(s.checked_auth(id, ticket, denied()).is_err());
            assert!(s.store.cached(&source, Some(&secret))?.is_none());
            assert!(!cancel.is_cancelled());
            assert_eq!(s.epoch, ticket);
            Ok(())
        })
        .unwrap();
}

/// 在回环地址单次提供本次配套目录。停止监听后再保存，能验证保存直接使用已接受票据。
/// 返回实际接收的请求头，核对主机、路径和认证隔离，不读取真实配置。
fn local_catalog(binding: &str, host: &str) -> (Source, std::thread::JoinHandle<String>) {
    use std::io::{BufRead, BufReader, Write};
    let listener = std::net::TcpListener::bind(binding).unwrap();
    let port = listener.local_addr().unwrap().port();
    let url = format!("http://{host}:{port}/prompts/catalog.json?ref=main");
    let source = serde_json::from_value(json!({
        "name":"测试团队","url":url,"auth":"none","httpConfirmedUrl":url
    }))
    .unwrap();
    let server = std::thread::spawn(move || {
        let (mut stream, _) = listener.accept().unwrap();
        stream
            .set_read_timeout(Some(std::time::Duration::from_secs(3)))
            .unwrap();
        let request = BufReader::new(&stream)
            .lines()
            .map(Result::unwrap)
            .take_while(|line| !line.is_empty())
            .collect::<Vec<_>>()
            .join("\n");
        let body = include_str!("../../../../docs/examples/catalog.json");
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nETag: \"team-1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        ).unwrap();
        request.to_ascii_lowercase()
    });
    (source, server)
}

#[test]
fn localhost_test_is_single_use_and_only_commits_after_successful_save() {
    tauri::async_runtime::block_on(async {
        let (mut draft, server) = local_catalog("127.0.0.1:0", "localhost");
        let state = Online::new(":memory:".into());
        let result = test_source(&state, draft.clone(), None, "draft-a".into())
            .await
            .unwrap();
        let header = server.join().unwrap();
        assert!(header.contains("host: localhost:"));
        assert!(header.starts_with("get /prompts/catalog.json?ref=main http/1.1"));
        assert!(
            !header.contains("authorization")
                && !header.contains("private-token")
                && !header.contains("cookie")
        );
        assert_eq!(result.catalog["prompts"].as_array().unwrap().len(), 3);
        assert_eq!(result.catalog["combinations"].as_array().unwrap().len(), 1);
        let mut other = serde_json::to_value(&draft).unwrap();
        let changed = draft.url.replace("main", "other");
        other["url"] = json!(changed);
        other["httpConfirmedUrl"] = json!(changed);
        let mismatch = save_source(
            &state,
            serde_json::from_value(other).unwrap(),
            None,
            result.ticket,
            false,
        )
        .await;
        assert_eq!(mismatch.err().unwrap(), STALE);
        state
            .access(|s| {
                assert_eq!(s.store.settings.current, "official");
                assert_eq!(s.store.settings.sources.len(), 1);
                // 同时出现一次列表请求不会使独立试连失效。
                s.invalidate_refresh();
                Ok(())
            })
            .unwrap();
        draft.name = "团队目录".into();
        let settings = save_source(&state, draft, None, result.ticket, false)
            .await
            .unwrap();
        let saved = settings.find(&settings.current).unwrap().clone();
        state
            .access(|s| {
                assert!(s.probe.is_none());
                let cached = s.store.cached(&saved, None)?.unwrap();
                assert_eq!(cached.catalog, result.catalog);
                assert_eq!(cached.etag.as_deref(), Some("\"team-1\""));
                assert_eq!(cached.checked_at, result.checked_at);
                Ok(())
            })
            .unwrap();
        assert!(save_source(&state, saved, None, result.ticket, false)
            .await
            .is_err());
    })
}

#[test]
fn ipv4_refresh_keeps_cache_after_network_failure_and_reopens_offline() {
    tauri::async_runtime::block_on(async {
        let (draft, server) = local_catalog("127.0.0.1:0", "127.0.0.1");
        let path =
            std::env::temp_dir().join(format!("agent-tips-online-{}.db", uuid::Uuid::new_v4()));
        let state = Online::new(path.clone());
        let settings = save_source(&state, draft, None, None, false).await.unwrap();
        let id = settings.current;
        let result = refresh(&state, id.clone(), false).await.unwrap();
        let header = server.join().unwrap();
        assert!(!header.contains("authorization") && !header.contains("private-token"));
        state
            .access(|s| s.accept(&id, result.ticket.unwrap()))
            .unwrap();
        // 监听器已关闭，明确的网络失败不可覆盖最后有效版本。
        assert!(refresh(&state, id.clone(), false)
            .await
            .err()
            .unwrap()
            .starts_with("NETWORK:"));
        drop(state);
        let reopened = Online::new(path.clone());
        reopened
            .access(|s| {
                let saved = s.store.settings.active(&id)?;
                assert!(saved.confirmed_address().is_ok());
                assert_eq!(
                    s.store.cached(saved, None)?.unwrap().catalog,
                    result.catalog
                );
                Ok(())
            })
            .unwrap();
        drop(reopened);
        std::fs::remove_file(path).unwrap();
    })
}

#[test]
fn ipv6_loopback_sends_only_anonymous_get() {
    tauri::async_runtime::block_on(async {
        let (draft, server) = local_catalog("[::1]:0", "[::1]");
        let state = Online::new(":memory:".into());
        let key = Secret::new("temporary").unwrap();
        assert!(transport::request(&draft, Some(&key), None).await.is_err());
        assert!(
            save_source(&state, draft.clone(), Some("temporary".into()), None, true)
                .await
                .is_err()
        );
        assert!(test_source(
            &state,
            draft.clone(),
            Some("temporary".into()),
            "bad".into()
        )
        .await
        .is_err());
        assert!(test_source(&state, draft, None, "v6".into()).await.is_ok());
        let request = server.join().unwrap();
        assert!(request.contains("host: [::1]:"));
        assert!(!request.contains("authorization") && !request.contains("private-token"));
    })
}

#[test]
fn offline_setup_and_missing_confirmation_cannot_start_requests() {
    tauri::async_runtime::block_on(async {
        let state = Online::new(":memory:".into());
        state
            .access(|s| {
                let settings = Settings {
                    enabled: false,
                    ..Default::default()
                };
                s.replace(settings, None, None)?;
                Ok(())
            })
            .unwrap();
        let url = "http://team.invalid:8821/prompts/catalog.json";
        let input = serde_json::from_value(
            json!({"name":"离线团队","url":url,"auth":"none","httpConfirmedUrl":url}),
        )
        .unwrap();
        let settings = save_source(&state, input, None, None, false).await.unwrap();
        let draft = settings.find(&settings.current).unwrap().clone();
        assert!(test_source(&state, draft, None, "offline".into())
            .await
            .is_err());
        assert!(refresh(&state, settings.current.clone(), false)
            .await
            .is_err());
        let mut invalid = serde_json::to_value(settings).unwrap();
        invalid["enabled"] = json!(true);
        invalid["sources"][1]["httpConfirmedUrl"] = json!("http://another.invalid");
        let mut missing: Settings = serde_json::from_value(invalid).unwrap();
        missing.sources[1].discard_invalid_confirmation();
        missing.validate(None).unwrap();
        let id = missing.current.clone();
        state
            .access(|s| {
                // 模拟从旧磁盘读回失效的确认记录。新增和改写 HTTP 记录时不可通过兼容路径存入。
                assert!(s.replace(missing.clone(), None, None).is_err());
                s.store.settings = missing;
                Ok(())
            })
            .unwrap();
        assert!(refresh(&state, id, false)
            .await
            .err()
            .unwrap()
            .starts_with("HTTP:"));
    })
}

/// 连接已建立但服务端不返回数据时，取消需立即生效，不能等待网络超时，也不能持有配置锁。
#[test]
fn cancel_during_transfer_releases_the_draft_and_preserves_settings() {
    tauri::async_runtime::block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/catalog.json", listener.local_addr().unwrap());
        let draft = serde_json::from_value(
            json!({"name":"取消","url":url,"auth":"none","httpConfirmedUrl":url}),
        )
        .unwrap();
        let state = Online::new(":memory:".into());
        let pending = test_source(&state, draft, None, "cancel".into());
        tokio::pin!(pending);
        let _stream = tokio::select! {
            result = &mut pending => panic!("unexpected completion: {}",result.is_ok()),
            connection = listener.accept() => connection.unwrap(),
        };
        state
            .access(|s| {
                s.cancel_test();
                assert_eq!(s.store.settings.current, "official");
                assert!(s.probe.is_none());
                Ok(())
            })
            .unwrap();
        let result = tokio::time::timeout(std::time::Duration::from_secs(1), pending)
            .await
            .unwrap();
        assert_eq!(result.err().unwrap(), STALE);
    })
}

#[test]
fn tested_private_response_is_reencrypted_only_for_the_matching_token() {
    let source = Secret::new("sample-a").unwrap();
    let saved = Secret::new("sample-a").unwrap();
    let other = Secret::new("sample-b").unwrap();
    let proof = source.test_credential().unwrap();
    let original = "示例".as_bytes().to_vec();
    let mut bytes = original.clone();
    source.seal("trial", &mut bytes).unwrap();
    assert!(proof.rebind("trial", "saved", &other, &mut bytes).is_err());
    proof.rebind("trial", "saved", &saved, &mut bytes).unwrap();
    assert!(source.open("trial", &mut bytes.clone()).is_err());
    saved.open("saved", &mut bytes).unwrap();
    assert_eq!(bytes, original);
}

#[test]
fn server_errors_are_classified_without_returning_remote_text() {
    tauri::async_runtime::block_on(async {
        let page = transport::fetch(
            fixture("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n<html>private-body</html>"),
            false,
            None,
        )
        .await
        .err()
        .unwrap();
        assert!(page.starts_with("FORMAT:") && !page.contains("private-body"));
        let metadata = transport::fetch(
            fixture(concat!(
                "HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n",
                r#"{"encoding":"base64","content":"private-body","path":"catalog.json"}"#,
            )),
            false,
            None,
        )
        .await
        .err()
        .unwrap();
        assert!(metadata.contains("文件信息") && !metadata.contains("private-body"));
        let private = transport::fetch(fixture("HTTP/1.1 404 Not Found\r\n\r\n"), true, None)
            .await
            .err()
            .unwrap();
        assert!(
            private.starts_with("AUTH:")
                && private.contains("仓库权限")
                && private.contains("分支名称")
        );
        let limited = transport::fetch(
            fixture("HTTP/1.1 429 Too Many Requests\r\n\r\n"),
            false,
            None,
        )
        .await
        .err()
        .unwrap();
        assert!(limited.starts_with("RATE:"));
    })
}

/// 使用内存凭据和内存数据库，确认私有 HTTPS 来源切换为匿名 HTTP 时仅在保存成功后清理旧身份。
#[test]
fn replacing_a_private_source_preserves_it_until_http_save_succeeds() {
    tauri::async_runtime::block_on(async {
        let state = Online::new(":memory:".into());
        let draft = serde_json::from_value(
            json!({"name":"旧来源","url":"https://git.example/catalog.json","auth":"bearer"}),
        )
        .unwrap();
        let initial = save_source(&state, draft, Some("sample".into()), None, false)
            .await
            .unwrap();
        let original = initial.find(&initial.current).unwrap().clone();
        let key = original.secret().unwrap().unwrap();
        let mut bytes = serde_json::to_vec(&Cache {
            catalog: json!({"old":true}),
            checked_at: 1,
            etag: None,
        })
        .unwrap();
        key.seal(&original.id, &mut bytes).unwrap();
        state
            .access(|s| s.store.save_cache(&original, &bytes))
            .unwrap();
        let url = "http://127.0.0.1:8080/prompts/catalog.json";
        let mut edit = json!({"id":original.id,"name":"内网","url":url,"auth":"none"});
        let unconfirmed = serde_json::from_value(edit.clone()).unwrap();
        assert!(save_source(&state, unconfirmed, None, None, true)
            .await
            .is_err());
        edit["httpConfirmedUrl"] = json!(url);
        let confirmed: Source = serde_json::from_value(edit).unwrap();
        assert!(
            save_source(&state, confirmed.clone(), Some("draft".into()), None, true)
                .await
                .is_err()
        );
        state
            .access(|s| {
                let saved = s.saved_secret(&original)?;
                assert!(s.store.cached(&original, saved.as_ref())?.is_some());
                Ok(())
            })
            .unwrap();
        let next = save_source(&state, confirmed, None, None, false)
            .await
            .unwrap();
        assert_ne!(next.current, original.id);
        assert!(original.secret().is_err());
        state
            .access(|s| {
                assert!(s.store.cached(&original, Some(&key))?.is_none());
                assert!(s.store.cached(next.find(&next.current)?, None)?.is_none());
                Ok(())
            })
            .unwrap();
    })
}

/// 服务端接受 TCP 连接却一直没有响应时，缩短测试专用请求期限，验证超时分类不泄漏完整地址。
#[test]
fn timeout_is_a_recoverable_network_error() {
    tauri::async_runtime::block_on(async {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/catalog.json", listener.local_addr().unwrap());
        let draft = serde_json::from_value(
            json!({"name":"超时","url":url,"auth":"none","httpConfirmedUrl":url}),
        )
        .unwrap();
        let request = transport::request(&draft, None, None)
            .await
            .unwrap()
            .timeout(std::time::Duration::from_millis(100));
        let result = transport::fetch(request, false, None).await.err().unwrap();
        assert!(result.starts_with("NETWORK:") && !result.contains("127.0.0.1"));
    })
}

/// 删除或破坏已保存凭据会撤销受限缓存；输入错误的新令牌不能借用原凭据也不能清缓存。
#[test]
fn missing_vault_entry_revokes_only_the_saved_private_cache() {
    let state = Online::new(":memory:".into());
    state
        .access(|s| {
            let input = serde_json::from_value(json!({
                "name":"测试团队","url":"https://git.example/catalog.json","auth":"token"
            }))
            .unwrap();
            let (settings, _) = s.store.settings.prepare(input)?;
            let current = settings.find(&settings.current)?.clone();
            let key = Secret::new("temporary")?;
            let mut bytes = serde_json::to_vec(&Cache {
                catalog: json!({"revision":"latest"}),
                checked_at: 1,
                etag: None,
            })
            .unwrap();
            key.seal(&current.id, &mut bytes)?;
            // 模拟凭据从系统外部被删除，数据库里仅剩此身份已加密的缓存。
            s.store.replace(settings, None, None, Some(&bytes))?;
            assert!(new_token(&current, Some(" ")).is_err());
            assert!(s.store.cached(&current, Some(&key))?.is_some());
            assert_eq!(
                s.saved_secret(&current).err().unwrap(),
                credentials::MISSING
            );
            assert!(s.store.cached(&current, Some(&key))?.is_none());
            Ok(())
        })
        .unwrap();
}

/// 不声明 Content-Length 的服务也必须被实际字节数上限拦截，避免只检查头部造成过量读取。
#[test]
fn streamed_body_over_limit_without_declared_size_is_rejected() {
    use std::io::{Read, Write};
    tauri::async_runtime::block_on(async {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}/catalog.json", listener.local_addr().unwrap());
        let draft = serde_json::from_value(json!({
            "name":"大目录","url":url,"auth":"none","httpConfirmedUrl":url
        }))
        .unwrap();
        let server = std::thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            let mut request = [0; 1024];
            assert!(stream.read(&mut request).unwrap() > 0);
            stream
                .write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n")
                .unwrap();
            stream.write_all(&vec![b' '; 5 * 1024 * 1024 + 1]).unwrap();
        });
        let result = transport::download(&draft, None, None).await.err().unwrap();
        server.join().unwrap();
        assert!(result.starts_with("SIZE:"));
    })
}
