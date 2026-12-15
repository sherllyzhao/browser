/**
 * 发布成功页脚本
 * 用于在发布成功跳转到列表页后：
 * 1. 发送统计接口
 * 2. 通知首页刷新
 * 3. 关闭窗口
 *
 * 适用平台：
 * - 抖音: https://creator.douyin.com/creator-micro/content/manage?enter_from=publish
 * - 小红书: https://creator.xiaohongshu.com/publish/success*
 * - 视频号: https://channels.weixin.qq.com/platform/post/list*
 * - 网易号: https://mp.163.com/subscribe_v4/index.html#/content-manage*
 * - 企鹅号: https://om.qq.com/main/management/articleManage
 * - 百家号: https://baijiahao.baidu.com/builder/rc/clue*
 * - 新浪: https://card.weibo.com/article/v5/editor#/draft/*
 */

(async function() {
  'use strict';

  // ===========================
  // 🔑 排除编辑页和草稿页，避免误触发
  // ===========================
  const currentUrl = window.location.href;
  const currentPath = window.location.pathname;
  const isXiaohongshuPublishSuccessPage = (() => {
    try {
      const url = new URL(currentUrl);
      return url.hostname === 'creator.xiaohongshu.com'
        && (
          (url.pathname === '/publish/publish' && url.searchParams.get('published') === 'true')
          || url.pathname.startsWith('/publish/success')
        );
    } catch (_) {
      return false;
    }
  })();

  // 知乎定时发布会跳回文章草稿列表；该页面同时也是内容管理入口。
  const isZhihuScheduledSuccessPage = (() => {
    try {
      const url = new URL(currentUrl);
      return url.hostname === 'www.zhihu.com'
        && url.pathname === '/creator/manage/creation/draft'
        && url.searchParams.get('type') === 'article';
    } catch (_) {
      return false;
    }
  })();

  if (isZhihuScheduledSuccessPage) {
    // 必须由主进程确认窗口用途，不能仅凭同域 localStorage 判断是否正在发布。
    const api = window.browserAPI;
    if (!api || typeof api.getWindowContext !== 'function' || typeof api.getWindowId !== 'function') {
      console.log('[发布成功] ℹ️ 无法确认知乎窗口用途，跳过处理');
      return;
    }
    try {
      const context = await api.getWindowContext();
      if (!context || context.purpose !== 'publish') {
        console.log('[发布成功] ℹ️ 知乎内容管理或其他非发布窗口，跳过处理');
        return;
      }
    } catch (e) {
      console.warn('[发布成功] ⚠️ 获取知乎窗口用途失败，跳过处理:', e.message);
      return;
    }
  }

  // 知乎编辑页：/write 或 /p/xxx/edit
  // 其他平台的编辑页关键词
  const editPagePatterns = [
    '/write',
    '/edit',
    '/draft',
    '/publish',
    '/upload',
    '/addarticle'
  ];

  // 小红书成功页带 /publish，知乎定时成功页带 /draft，需精确排除通用规则。
  if (!isXiaohongshuPublishSuccessPage && !isZhihuScheduledSuccessPage && editPagePatterns.some(pattern => currentPath.includes(pattern))) {
    console.log(`[发布成功] ⏭️ 检测到编辑页 URL (${currentPath})，跳过执行`);
    return;
  }

  console.log(`[发布成功] ✅ 检测到成功页或非编辑页 URL (${currentPath})，继续执行`);

  // ===========================
  // 🔑 检查 common.js 依赖并提供降级实现
  // ===========================
  if (typeof window.getRandomDelayMs !== "function") {
    console.warn("[发布成功] ⚠️ common.js 未正确加载，使用降级实现");
    window.getRandomDelayMs = function (ms, jitterMs) {
      const baseMs = Number.isFinite(Number(ms)) ? Math.max(0, Math.floor(Number(ms))) : 0;
      const hasCustomJitter = jitterMs !== null && typeof jitterMs !== "undefined" && Number.isFinite(Number(jitterMs));
      const resolvedJitterMs = hasCustomJitter
        ? Math.max(0, Math.floor(Number(jitterMs)))
        : Math.max(80, Math.round(baseMs * 0.35));
      return baseMs + Math.floor(Math.random() * (resolvedJitterMs + 1));
    };
  }

  // 防止脚本重复注入
  if (window.__PUBLISH_SUCCESS_LOADED__) {
    console.log('[发布成功] ⚠️ 脚本已加载，跳过');
    return;
  }
  window.__PUBLISH_SUCCESS_LOADED__ = true;

  console.log('═══════════════════════════════════════');
  console.log('✅ 发布成功页脚本已注入');
  console.log('📍 当前 URL:', window.location.href);
  console.log('🕐 注入时间:', new Date().toLocaleString());
  console.log('═══════════════════════════════════════');

  // 获取当前窗口 ID（提前获取，用于后续检测）
  let windowId = null;
  try {
    windowId = await window.browserAPI.getWindowId();
    console.log('[发布成功] 当前窗口 ID:', windowId);
  } catch (e) {
    console.error('[发布成功] ❌ 获取窗口 ID 失败:', e);
  }

  // 🔴 先检查是否有发布成功标记，没有就不执行后续逻辑
  // 这样可以避免干扰正常的页面浏览
  // 🔑 检查多种可能的标记来源（localStorage + globalData）
  const allLocalStorageKeys = Object.keys(localStorage);
  const hasPublishSuccessKey = allLocalStorageKeys.some(k => k.startsWith('PUBLISH_SUCCESS_DATA_'));

  // 🔑 同时检查 globalData（更可靠，不受域名隔离限制）
  let hasGlobalDataFlag = false;
  let globalPublishData = null;
  if (windowId && window.browserAPI && window.browserAPI.getGlobalData) {
    try {
      globalPublishData = await window.browserAPI.getGlobalData(`PUBLISH_SUCCESS_DATA_${windowId}`);
      hasGlobalDataFlag = !!globalPublishData;
      console.log('[发布成功] 🔍 globalData 检测:', hasGlobalDataFlag ? '有数据' : '无数据');
    } catch (e) {
      console.log('[发布成功] ⚠️ globalData 检测失败:', e.message);
    }
  }

  let zhihuPublishData = null;
  if (isZhihuScheduledSuccessPage) {
    // 仅接受当前窗口的有效标记，忽略通用标记和其他窗口的历史数据。
    try {
      if (windowId) {
        zhihuPublishData = globalPublishData?.publishId
          ? globalPublishData
          : JSON.parse(localStorage.getItem(`PUBLISH_SUCCESS_DATA_${windowId}`) || 'null');
      }
    } catch (e) {
      console.warn('[发布成功] ⚠️ 读取知乎当前窗口发布标记失败:', e.message);
    }
    if (!zhihuPublishData?.publishId) {
      console.log('[发布成功] ℹ️ 知乎当前窗口没有有效发布标记，跳过处理');
      return;
    }
  }

  console.log('[发布成功] 🔍 检测发布标记...');
  console.log('[发布成功] - sohuPublishSuccessFlag:', !!window.__sohuPublishSuccessFlag);
  console.log('[发布成功] - PUBLISH_SUCCESS_DATA:', !!localStorage.getItem('PUBLISH_SUCCESS_DATA'));
  console.log('[发布成功] - PUBLISH_SUCCESS_DATA_* keys:', hasPublishSuccessKey);
  console.log('[发布成功] - globalData flag:', hasGlobalDataFlag);
  if (hasPublishSuccessKey) {
    const matchedKeys = allLocalStorageKeys.filter(k => k.startsWith('PUBLISH_SUCCESS_DATA_'));
    console.log('[发布成功] - 匹配的 localStorage keys:', matchedKeys);
  }

  const hasPublishFlag = window.__sohuPublishSuccessFlag ||
                         localStorage.getItem('PUBLISH_SUCCESS_DATA') ||
                         hasPublishSuccessKey ||
                         hasGlobalDataFlag;

  if (!hasPublishFlag) {
    console.log('[发布成功] ℹ️ 未检测到发布成功标记，可能是正常浏览，跳过处理');
    return;
  }

  // 延迟执行，确保页面完全加载
  setTimeout(async () => {
    console.log('[发布成功] 🎉 检测到发布成功页，开始处理...');

    // 读取保存的发布数据
    // 优先级：globalData > 窗口专属 localStorage > 通用 localStorage
    let publishData = zhihuPublishData;
    let usedSource = zhihuPublishData ? '知乎当前窗口标记' : null;
    try {
      // 1. 优先使用 globalData（最可靠）
      if (!publishData && globalPublishData) {
        publishData = globalPublishData;
        usedSource = 'globalData';
        console.log('[发布成功] 📦 从 globalData 读取到数据:', publishData);
      }

      // 2. 尝试窗口专属 localStorage key
      if (!publishData && windowId) {
        const windowSpecificKey = `PUBLISH_SUCCESS_DATA_${windowId}`;
        console.log('[发布成功] 🔍 尝试读取窗口专属 key:', windowSpecificKey);
        const savedData = localStorage.getItem(windowSpecificKey);
        if (savedData) {
          publishData = JSON.parse(savedData);
          usedSource = `localStorage:${windowSpecificKey}`;
          console.log('[发布成功] 📦 读取到窗口专属数据:', publishData);
        }
      }

      // 3. 尝试通用 localStorage key（兼容旧版本）
      if (!publishData) {
        console.log('[发布成功] 🔍 尝试读取通用 key: PUBLISH_SUCCESS_DATA');
        const savedData = localStorage.getItem('PUBLISH_SUCCESS_DATA');
        if (savedData) {
          publishData = JSON.parse(savedData);
          usedSource = 'localStorage:PUBLISH_SUCCESS_DATA';
          console.log('[发布成功] 📦 读取到通用数据:', publishData);
        }
      }

      // 打印所有 PUBLISH_SUCCESS_DATA 相关的 key（调试用）
      console.log('[发布成功] 🔍 localStorage 中所有 PUBLISH_SUCCESS_DATA 相关的 key:');
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key && key.includes('PUBLISH_SUCCESS_DATA')) {
          console.log(`  - ${key}: ${localStorage.getItem(key)}`);
        }
      }
    } catch (e) {
      console.error('[发布成功] ❌ 读取数据失败:', e);
    }

    console.log('[发布成功] 📋 数据来源:', usedSource);
    console.log('[发布成功] 📋 最终 publishId:', publishData?.publishId);

    const successTaskToken = window.resolvePublishTaskToken
      ? window.resolvePublishTaskToken(publishData, '发布成功页')
      : String(publishData?.taskToken || publishData?.__publishTaskToken || window.__CURRENT_PUBLISH_TASK_TOKEN__ || 'task_default').trim() || 'task_default';
    if (typeof window.setCurrentPublishTaskToken === 'function') {
      window.setCurrentPublishTaskToken(successTaskToken);
    } else {
      window.__CURRENT_PUBLISH_TASK_TOKEN__ = successTaskToken;
    }
    console.log('[发布成功] 📋 最终 taskToken:', successTaskToken);


    // 发送统计接口（带超时检测）
    if (publishData && publishData.publishId) {
      try {
        console.log('[发布成功] 📤 发送成功统计...');
        let reportResult = null;

        if (window.sendStatistics) {
          // 如果有 sendStatistics 函数，使用它
          console.log('[发布成功] 📤 使用 sendStatistics 函数...');
          reportResult = await window.sendStatistics(publishData.publishId, '发布成功页', { taskToken: successTaskToken });
          console.log('[发布成功] ✅ sendStatistics 完成:', reportResult);
        } else {
          // 使用新的超时检测上报函数
          const scanData = window.buildStatisticsRequestData
            ? await window.buildStatisticsRequestData(publishData.publishId)
            : { data: JSON.stringify({ id: publishData.publishId }) };
          let url = await getStatisticsUrl();

          console.log('[发布成功] 📤 使用 reportStatisticsWithTimeout 发送...');
          reportResult = await window.reportStatisticsWithTimeout(url, scanData, {
            timeout: 8000,    // 8 秒超时
            retries: 3,       // 重试 3 次
            retryDelay: 1000  // 重试间隔 1 秒
          });

          if (reportResult.success) {
            console.log('[发布成功] ✅ 统计接口请求成功，状态码:', reportResult.status);
          } else {
            if (reportResult.isTimeout) {
              console.warn('[发布成功] ⏱️ 统计接口请求超时，但继续处理');
            } else {
              console.error('[发布成功] ❌ 统计接口请求失败:', reportResult.error);
            }
          }
        }
      } catch (e) {
        console.error('[发布成功] ❌ 统计接口处理出错:', e);
      }
    }

    // 通知首页刷新
    console.log('[发布成功] 📤 准备通知首页刷新...');
    console.log('[发布成功] browserAPI 存在:', !!window.browserAPI);
    console.log('[发布成功] browserAPI.sendToHome 存在:', !!(window.browserAPI && window.browserAPI.sendToHome));

    if (window.browserAPI && window.browserAPI.sendToHome) {
      try {
        console.log('[发布成功] 📤 调用 browserAPI.sendToHome...');
        window.browserAPI.sendToHome('发布成功，刷新数据');
        console.log('[发布成功] ✅ browserAPI.sendToHome 调用完成');
      } catch (e) {
        console.error('[发布成功] ❌ browserAPI.sendToHome 调用出错:', e);
      }
    } else if (typeof sendMessageToParent === 'function') {
      console.log('[发布成功] 📤 通过 sendMessageToParent 通知首页...');
      sendMessageToParent('发布成功，刷新数据');
    } else {
      console.error('[发布成功] ❌ 没有可用的消息发送方式！');
    }

    // 清除临时数据
    try {
      // 🔑 清除 globalData（发布成功标记和发布数据）
      if (windowId && window.browserAPI && window.browserAPI.removeGlobalData) {
        try {
          // 清除发布成功标记
          await window.browserAPI.removeGlobalData(`PUBLISH_SUCCESS_DATA_${windowId}`);
          console.log('[发布成功] 🗑️ 已清除 globalData: PUBLISH_SUCCESS_DATA_' + windowId);

          // publish_data_window 需要保留到窗口真正关闭，供主进程 close handler 保存最新登录态。
          console.log('[发布成功] ⏳ 保留 globalData: publish_data_window_' + windowId + '，交给主进程关闭后清理');
        } catch (e) {
          console.log('[发布成功] ⚠️ 清除 globalData 失败:', e.message);
        }
      }

      // 清除 localStorage 数据
      if (windowId) {
        localStorage.removeItem(`PUBLISH_SUCCESS_DATA_${windowId}`);
        // 清除窗口专属的平台数据
        localStorage.removeItem(`SHIPINHAO_PUBLISH_DATA_${windowId}`);
        localStorage.removeItem(`SHIPINHAO_PUBLISH_URL_${windowId}`);
      }
      // 清除其他平台数据（兼容旧版本）
      localStorage.removeItem('PUBLISH_SUCCESS_DATA');
      localStorage.removeItem('DOUYIN_PUBLISH_DATA');
      localStorage.removeItem('XHS_PUBLISH_DATA');
      localStorage.removeItem('SHIPINHAO_PUBLISH_DATA');
      localStorage.removeItem('BJH_PUBLISH_DATA');

      // 🔑 不要清除 toPath，保持它为发布页路径
      // 这样下次打开发布页时，搜狐号会根据 toPath 跳转到发布页，而不是首页
      console.log('[发布成功] 💡 保留 toPath，防止下次打开发布页时跳转到首页');

      console.log('[发布成功] 🗑️ 已清除临时数据');
    } catch (e) {
      // 忽略清除失败
    }

    // 上报完成后等 15 秒再关窗：接口不稳定时给上报请求留足回包时间，避免窗口关早了上报丢失
    if (typeof window.delay === 'function') {
      await window.delay(15000);
    } else {
      await new Promise(resolve => setTimeout(resolve, 15000));
    }

    // 开发模式下不关闭窗口（browserAPI.isProduction 为 false 时是开发环境）
    const isDev = window.browserAPI && window.browserAPI.isProduction === false;
    if (isDev) {
      console.log('[发布成功] 🔧 开发模式：跳过关闭窗口，可查看控制台');
      console.log('[发布成功] ✅ 处理完成！');
      return;
    }

    // 关闭窗口
    if (window.browserAPI && window.browserAPI.closeCurrentWindow) {
      try {
        console.log('[发布成功] 🚪 正在关闭窗口...');
        await window.browserAPI.closeCurrentWindow();
      } catch (e) {
        console.error('[发布成功] ❌ 关闭窗口失败:', e);
      }
    } else {
      console.log('[发布成功] ⚠️ browserAPI 不可用，尝试 window.close()');
      window.close();
    }
  }, window.getRandomDelayMs(2000)); // 延迟 2 秒执行

})();
