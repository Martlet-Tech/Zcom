//! 前端接收帧的统一出口。
//!
//! 串口 / TCP / UDP / SSH 四条兄弟管线把数据以同一个 `serial-data` 事件
//! 推给前端，emit 逻辑因此收敛到一处：各 cmd 模块只管读，不管怎么发。

use tauri::Emitter;

/// 推送一帧接收数据。`frame_end` 标记该帧是否完整（用于前端帧聚合）。
pub(crate) fn emit_serial_data(app: &tauri::AppHandle, data: Vec<u8>, frame_end: bool) {
    let _ = app.emit(
        "serial-data",
        serde_json::json!({ "bytes": data, "frameEnd": frame_end }),
    );
}
