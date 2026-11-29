package tests;

import static org.junit.jupiter.api.Assertions.assertEquals;

import org.junit.jupiter.api.Order;
import org.junit.jupiter.api.Test;
import pages.LoginPage;
import pages.UsersPage;

@Order(9)
public class AddUserTestPOMTest extends BaseTest {

  @Test
  public void addUser() {
    LoginPage loginPage = new LoginPage(driver);
    loginPage.login(username, password);

    UsersPage usersPage = new UsersPage(driver);
    usersPage.navigateToUsersPage();
    usersPage.addUser("usertest", "usertest123", "user@test.com");

    assertEquals("usertest", usersPage.getRow(1).getUsername());
  }
}
