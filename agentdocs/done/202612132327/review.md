bash desktop/test.sh 通过。test_densePilePreview 验证128、129、500、12层变化、请求与顺序。Qt offscreen 650×400，500层展开收起，三轮最长帧间隔中位数空图77.02→29.52ms，同一张本地PNG重复使用112.45→37.92ms。空图截图整体RMSE 0.00795，中间阴影较淡。未测独立图片解码或实体屏幕。
