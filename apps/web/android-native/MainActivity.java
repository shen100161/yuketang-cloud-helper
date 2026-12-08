package cn.yktcloud.helper;

import android.os.Bundle;
import com.getcapacitor.BridgeActivity;

public class MainActivity extends BridgeActivity {
    @Override
    public void onCreate(Bundle savedInstanceState) {
        registerPlugin(YktNativePlugin.class);
        super.onCreate(savedInstanceState);
    }
}
