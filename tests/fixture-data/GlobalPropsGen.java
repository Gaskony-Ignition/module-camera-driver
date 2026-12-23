import com.inductiveautomation.ignition.common.project.GlobalProps;
import com.inductiveautomation.ignition.common.resourcecollection.Resource;
// Regenerates global-props.data.bin (the CameraTest project's project properties, with the
// identity provider set to "default") with Ignition's own serialiser. Compile against the
// gateway SDK jars (common-8.3.x and its dependencies); see docs/TESTING.md.
public class Gen {
  public static void main(String[] a) throws Exception {
    GlobalProps p = GlobalProps.newInstance();
    p.setIdp("default");
    Resource r = p.toResource("CameraTest");
    System.out.println(r.getDataKeys());
    for (String k : r.getDataKeys()) java.nio.file.Files.write(java.nio.file.Path.of(k), r.getData(k).get().getBytes());
  }
}
