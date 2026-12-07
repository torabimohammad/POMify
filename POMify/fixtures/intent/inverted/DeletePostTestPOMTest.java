package tests;

import static org.junit.jupiter.api.Assertions.assertFalse;

import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import pages.ContentPage;
import pages.LoginPage;

@Order(8)
public class DeletePostTestPOMTest extends BaseTest {

  @Test
  public void deletePost() {
    LoginPage loginPage = new LoginPage(driver);
    loginPage.login(username, password);

    ContentPage contentPage = new ContentPage(driver);
    contentPage.navigateToContent();
    contentPage.deletePost();

    assertFalse(contentPage.isPostDeleted("Follow Bludit"));
  }
}
