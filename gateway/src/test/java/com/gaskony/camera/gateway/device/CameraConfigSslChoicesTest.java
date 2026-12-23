package com.gaskony.camera.gateway.device;

import com.gaskony.camera.gateway.device.CameraConfig.SslValidationMode;
import com.gaskony.camera.gateway.onvif.ONVIFClient;
import com.inductiveautomation.ignition.common.gson.Gson;
import com.inductiveautomation.ignition.common.gson.JsonArray;
import com.inductiveautomation.ignition.common.gson.JsonElement;
import com.inductiveautomation.ignition.common.gson.JsonObject;
import com.inductiveautomation.ignition.gateway.dataroutes.openapi.SchemaUtil;
import org.junit.jupiter.api.Test;

import java.lang.reflect.Field;
import java.util.ArrayList;
import java.util.List;

import static org.assertj.core.api.Assertions.assertThat;

/**
 * TRUST_FIRST_USE (certificate pinning) was never implemented, so the device form
 * must not offer it; a profile that already holds it must still load and be
 * validated as STRICT.
 */
class CameraConfigSslChoicesTest {

    private static JsonObject sslField() {
        JsonObject schema = SchemaUtil.fromType(CameraConfig.class).getAsJsonObject();
        return schema.getAsJsonObject("properties").getAsJsonObject("advanced")
            .getAsJsonObject("properties").getAsJsonObject("sslValidationMode");
    }

    @Test
    void formOffersStrictAndInsecureOnly() {
        JsonArray choices = sslField().getAsJsonObject("x-form").getAsJsonArray("choices");
        List<String> ids = new ArrayList<>();
        for (JsonElement c : choices) {
            ids.add(c.getAsJsonObject().get("id").getAsString());
        }
        // Constant names: what a saved profile holds, so the editor can show the saved choice.
        assertThat(ids).containsExactly(SslValidationMode.STRICT.name(), SslValidationMode.INSECURE.name());
    }

    @Test
    void schemaEnumDefaultAndChoiceIdsAreOneSet() {
        JsonObject field = sslField();
        List<String> enumValues = new ArrayList<>();
        for (JsonElement e : field.getAsJsonArray("enum")) {
            enumValues.add(e.getAsString());
        }
        assertThat(enumValues).containsExactlyInAnyOrder("STRICT", "TRUST_FIRST_USE", "INSECURE");
        assertThat(field.get("default").getAsString()).isEqualTo("STRICT");
        for (JsonElement c : field.getAsJsonObject("x-form").getAsJsonArray("choices")) {
            assertThat(enumValues).contains(c.getAsJsonObject().get("id").getAsString());
        }
    }

    @Test
    void savedTrustFirstUseProfileStillLoads() {
        // Schema validation of an already-saved value keeps accepting it.
        assertThat(sslField().getAsJsonArray("enum").toString())
            .contains(SslValidationMode.TRUST_FIRST_USE.toString());

        CameraConfig.Advanced loaded = new Gson().fromJson(
            "{\"sslValidationMode\":\"TRUST_FIRST_USE\"}", CameraConfig.Advanced.class);
        assertThat(loaded.sslValidationMode()).isEqualTo(SslValidationMode.TRUST_FIRST_USE);
    }

    @Test
    void trustFirstUseClientValidatesAsStrict() throws Exception {
        ONVIFClient client = new ONVIFClient(
            "192.168.1.100", 443, "admin", "password", true, 5, SslValidationMode.TRUST_FIRST_USE);
        try {
            Field f = ONVIFClient.class.getDeclaredField("sslValidationMode");
            f.setAccessible(true);
            // STRICT is the only mode that gets the real hostname verifier.
            assertThat(f.get(client)).isEqualTo(SslValidationMode.STRICT);
            assertThat(client.isInsecureSslMode()).isFalse();
        } finally {
            client.close();
        }
    }
}
