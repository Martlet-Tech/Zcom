//! 原始接收字节流缓冲。
//!
//! 所有连接管线（串口 / TCP / UDP / SSH）统一经 emitter 落字节到这里。
//! 与 UI 模式无关：终端模式、调试模式、Hex 显示都不影响 MCP 读取。

use std::collections::VecDeque;
use std::sync::{Arc, Mutex as StdMutex};

const MAX_BYTES: usize = 1024 * 1024; // 1 MiB 上限，超出丢弃最旧数据

#[derive(Clone, Default)]
pub struct RawStream {
    inner: Arc<StdMutex<VecDeque<u8>>>,
}

impl RawStream {
    pub fn push(&self, data: &[u8]) {
        if let Ok(mut q) = self.inner.lock() {
            if q.len() + data.len() > MAX_BYTES {
                let drop = (q.len() + data.len() - MAX_BYTES).min(q.len());
                q.drain(..drop);
            }
            q.extend(data.iter().copied());
        }
    }

    pub fn read_all(&self) -> Vec<u8> {
        self.inner
            .lock()
            .map(|q| q.iter().copied().collect())
            .unwrap_or_default()
    }

    pub fn clear(&self) {
        if let Ok(mut q) = self.inner.lock() {
            q.clear();
        }
    }
}
